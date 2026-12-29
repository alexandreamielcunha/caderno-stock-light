import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { wins } from "../lib/sync.js";

export const SCHEMA = [
  "CREATE SEQUENCE IF NOT EXISTS records_rev",
  `CREATE TABLE IF NOT EXISTS records (
    id text PRIMARY KEY,
    kind text NOT NULL,
    updated_at bigint NOT NULL,
    deleted boolean NOT NULL DEFAULT false,
    data jsonb,
    rev bigint NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS records_rev_idx ON records (rev)",
  "CREATE TABLE IF NOT EXISTS info (k text PRIMARY KEY, v text NOT NULL)",
  `CREATE TABLE IF NOT EXISTS live_state (
    session_id text PRIMARY KEY,
    data jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS champ (
    k text PRIMARY KEY,
    data jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
];

const UPSERT = `INSERT INTO records (id, kind, updated_at, deleted, data, rev)
VALUES ($1, $2, $3, $4, $5::jsonb, nextval('records_rev'))
ON CONFLICT (id) DO UPDATE SET kind = EXCLUDED.kind, updated_at = EXCLUDED.updated_at,
  deleted = EXCLUDED.deleted, data = EXCLUDED.data, rev = nextval('records_rev')
WHERE EXCLUDED.updated_at > records.updated_at
  OR (EXCLUDED.updated_at = records.updated_at AND EXCLUDED.deleted AND NOT records.deleted)`;

/** Cria tabelas, índices e a sequência records_rev, sem gravar a época. */
export async function ensureAppSchema(db) {
  for (const sql of SCHEMA) await db.query(sql);
}

/** Armazenamento sobre qualquer cliente com query(sql, params) → { rows } (pg ou PGlite). */
export function createPgStore(db) {
  let ready = null;
  let epoch = "";
  function init() {
    if (!ready) {
      ready = (async () => {
        await ensureAppSchema(db);
        await db.query("INSERT INTO info (k, v) VALUES ('epoch', $1) ON CONFLICT (k) DO NOTHING", [randomUUID()]);
        epoch = (await db.query("SELECT v FROM info WHERE k = 'epoch'")).rows[0].v;
      })().catch((error) => {
        ready = null;
        throw error;
      });
    }
    return ready;
  }
  return {
    async epoch() {
      await init();
      return epoch;
    },
    async upsert(records) {
      await init();
      for (const r of records) {
        await db.query(UPSERT, [r.id, r.kind, r.updatedAt, r.deleted, r.deleted ? null : JSON.stringify(r.data)]);
      }
    },
    async purge(ids) {
      await init();
      await db.query("DELETE FROM records WHERE id = ANY($1::text[])", [ids]);
    },
    async changes(since) {
      await init();
      const { rows } = await db.query(
        "SELECT id, kind, updated_at, deleted, data, rev FROM records WHERE rev > $1 ORDER BY rev",
        [Math.max(0, Number(since) || 0)],
      );
      let rev = Math.max(0, Number(since) || 0);
      const records = rows.map((row) => {
        rev = Math.max(rev, Number(row.rev));
        const data = typeof row.data === "string" ? JSON.parse(row.data) : row.data;
        return { id: row.id, kind: row.kind, updatedAt: Number(row.updated_at), deleted: row.deleted, data: row.deleted ? null : data };
      });
      return { rev, records };
    },
    async getLive(sessionId) {
      await init();
      const { rows } = await db.query("SELECT data FROM live_state WHERE session_id = $1", [String(sessionId)]);
      if (!rows.length) return null;
      return typeof rows[0].data === "string" ? JSON.parse(rows[0].data) : rows[0].data;
    },
    async getChamp(key) {
      await init();
      const { rows } = await db.query("SELECT data FROM champ WHERE k = $1", [String(key)]);
      if (!rows.length) return null;
      return typeof rows[0].data === "string" ? JSON.parse(rows[0].data) : rows[0].data;
    },
    async putChamp(key, data) {
      await init();
      await db.query(
        `INSERT INTO champ (k, data, updated_at) VALUES ($1, $2::jsonb, now())
         ON CONFLICT (k) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
        [String(key), JSON.stringify(data)],
      );
    },
    async putLive(sessionId, state) {
      await init();
      await db.query(
        `INSERT INTO live_state (session_id, data, updated_at) VALUES ($1, $2::jsonb, now())
         ON CONFLICT (session_id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
        [String(sessionId), JSON.stringify(state)],
      );
    },
  };
}

/** Mesma regra de fusão, em memória (testes e uso local sem banco). */
export function createMemoryStore() {
  const rows = new Map();
  const live = new Map();
  const champ = new Map();
  let rev = 0;
  const id = randomUUID();
  return {
    async epoch() {
      return id;
    },
    async upsert(records) {
      for (const r of records) {
        const cur = rows.get(r.id);
        if (cur && !wins(r, cur)) continue;
        if (cur && cur.updatedAt === r.updatedAt && cur.deleted === r.deleted) continue;
        rev += 1;
        rows.set(r.id, { ...r, rev });
      }
    },
    async purge(ids) {
      for (const id of ids) rows.delete(id);
    },
    async changes(since) {
      const s = Math.max(0, Number(since) || 0);
      const records = [...rows.values()].filter((r) => r.rev > s).sort((a, b) => a.rev - b.rev);
      return { rev: records.length ? records[records.length - 1].rev : s, records: records.map(({ rev: _r, ...rest }) => rest) };
    },
    async getLive(sessionId) {
      return live.get(String(sessionId)) || null;
    },
    async putLive(sessionId, state) {
      live.set(String(sessionId), JSON.parse(JSON.stringify(state)));
    },
    async getChamp(key) {
      const v = champ.get(String(key));
      return v === undefined ? null : JSON.parse(JSON.stringify(v));
    },
    async putChamp(key, data) {
      champ.set(String(key), JSON.parse(JSON.stringify(data)));
    },
    _rows: rows,
  };
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function npmCi() {
  return new Promise((resolve, reject) => {
    const child = spawn("npm", ["ci", "--omit=dev", "--no-audit", "--no-fund"], { cwd: ROOT, stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`npm ci terminou com ${code}`))));
  });
}

async function loadPg() {
  try {
    return (await import("pg")).default;
  } catch {
    // O comando de build do serviço pode não ter instalado as dependências: instala uma vez no boot.
    console.log("pg não instalado; rodando npm ci --omit=dev");
    await npmCi();
    return (await import("pg")).default;
  }
}

function envUrl(value) {
  const url = String(value || "").trim();
  return url || "";
}

/** Pool pg preguiçoso. A URL interna da Render não usa TLS; host com ponto (externa/Neon) exige. */
export function createPgDb(url, { connectionTimeoutMillis = 15000 } = {}) {
  let poolPromise = null;
  async function pool() {
    if (!poolPromise) {
      poolPromise = (async () => {
        const pg = await loadPg();
        const host = new URL(url).hostname;
        const ssl = host.includes(".") ? { rejectUnauthorized: false } : undefined;
        const next = new pg.Pool({
          connectionString: url,
          ssl,
          max: 4,
          idleTimeoutMillis: 30000,
          connectionTimeoutMillis,
        });
        next.on("error", (error) => console.error("pg:", error.message));
        return next;
      })().catch((error) => {
        poolPromise = null;
        throw error;
      });
    }
    return poolPromise;
  }
  return {
    async query(sql, params) {
      return (await pool()).query(sql, params);
    },
    async connect() {
      return (await pool()).connect();
    },
    async end() {
      if (!poolPromise) return;
      const current = poolPromise;
      poolPromise = null;
      try {
        await (await current).end();
      } catch {
        /* pool já fechado ou nunca abriu */
      }
    },
  };
}

function openPgStore(url, options) {
  return createPgStore(createPgDb(url, options));
}

/** Abre o armazenamento do Render Postgres se DATABASE_URL existir; senão devolve null. */
export function openStoreFromEnv(env = process.env) {
  const url = envUrl(env.DATABASE_URL);
  if (!url) return null;
  return openPgStore(url);
}

const NEON_RETRY_DELAYS_MS = [500, 1500, 4000];

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function retryNeon(fn, { delays, sleep, log, label }) {
  let last;
  const waits = delays || NEON_RETRY_DELAYS_MS;
  for (let attempt = 0; attempt <= waits.length; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      last = error;
      if (attempt === waits.length) break;
      log.error(`neon: ${label} falhou (tentativa ${attempt + 1}); nova tentativa`);
      await sleep(waits[attempt]);
    }
  }
  throw last;
}

async function useNeon(neonDb, renderDb, result) {
  if (renderDb && typeof renderDb.end === "function") await renderDb.end();
  return { store: createPgStore(neonDb), backend: "neon", migration: result };
}

/**
 * Sem NEON_DATABASE_URL, o comportamento é o de sempre (DATABASE_URL ou memória).
 * Com NEON_DATABASE_URL, copia o Render uma vez, verifica e passa a usar o Neon.
 * Fallback ao Render só ocorre se o Neon foi alcançado, o marcador não existe e a cópia falhou.
 * Se o Neon não responde ou o marcador é desconhecido, tenta de novo e falha o boot.
 */
export async function openStoreForService(env = process.env, deps = {}) {
  const neonUrl = envUrl(env.NEON_DATABASE_URL);
  if (!neonUrl) return { store: openStoreFromEnv(env), backend: null };

  const { cutoverToNeon, readNeonCutoverState, redactSecrets } = await import("./neon-cutover.js");
  const renderUrl = envUrl(env.DATABASE_URL);
  const neonDb = deps.neonDb || createPgDb(neonUrl, { connectionTimeoutMillis: 30000 });
  const renderDb = deps.renderDb || (renderUrl ? createPgDb(renderUrl) : null);
  const log = deps.log || console;
  const sleep = deps.sleep || defaultSleep;
  const delays = deps.neonRetryDelaysMs || NEON_RETRY_DELAYS_MS;
  const safeError = (error) => redactSecrets(error && error.message ? error.message : String(error), [neonUrl, renderUrl]);

  let marker;
  try {
    marker = await retryNeon(() => readNeonCutoverState(neonDb), {
      delays,
      sleep,
      log,
      label: "leitura do marcador",
    });
  } catch (error) {
    const safe = safeError(error);
    log.error(`neon: não foi possível confirmar o marcador; o serviço não sobe no Render: ${safe}`);
    throw error;
  }

  if (marker.done) {
    log.log("neon: migração já concluída; usando Neon");
    return useNeon(neonDb, renderDb, { ok: true, already: true, counts: marker.counts });
  }

  try {
    const result = await cutoverToNeon({ source: renderDb, dest: neonDb, log });
    return useNeon(neonDb, renderDb, result);
  } catch (error) {
    const safe = safeError(error);
    let after;
    try {
      after = await retryNeon(() => readNeonCutoverState(neonDb), {
        delays,
        sleep,
        log,
        label: "releitura do marcador",
      });
    } catch (markerError) {
      log.error(`neon: cópia falhou e o marcador ficou desconhecido; o serviço não sobe no Render: ${safeError(markerError)}`);
      throw error;
    }
    if (after.done) {
      log.log("neon: migração já concluída; usando Neon");
      return useNeon(neonDb, renderDb, { ok: true, already: true, counts: after.counts });
    }
    if (!renderDb) {
      log.error(`neon: migração falhou e não há DATABASE_URL para fallback: ${safe}`);
      throw error;
    }
    try {
      await renderDb.query("SELECT 1");
    } catch (renderError) {
      log.error(`neon: migração falhou (${safe}); Render também indisponível (${safeError(renderError)})`);
      throw error;
    }
    log.error(`neon: migração falhou; usando o banco Render: ${safe}`);
    if (typeof neonDb.end === "function") await neonDb.end();
    return { store: createPgStore(renderDb), backend: "render", migration: { ok: false, error: safe } };
  }
}
