import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { wins } from "../lib/sync.js";

const SCHEMA = [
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

/** Armazenamento sobre qualquer cliente com query(sql, params) → { rows } (pg ou PGlite). */
export function createPgStore(db) {
  let ready = null;
  let epoch = "";
  function init() {
    if (!ready) {
      ready = (async () => {
        for (const sql of SCHEMA) await db.query(sql);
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

/** Abre o armazenamento do Render Postgres se DATABASE_URL existir; senão devolve null. */
export function openStoreFromEnv(env = process.env) {
  const url = env.DATABASE_URL;
  if (!url) return null;
  let poolPromise = null;
  const db = {
    async query(sql, params) {
      if (!poolPromise) {
        poolPromise = (async () => {
          const pg = await loadPg();
          const host = new URL(url).hostname;
          // A URL interna da Render não usa TLS; a externa (host com ponto) exige.
          const ssl = host.includes(".") ? { rejectUnauthorized: false } : undefined;
          const pool = new pg.Pool({ connectionString: url, ssl, max: 4, idleTimeoutMillis: 30000, connectionTimeoutMillis: 15000 });
          pool.on("error", (error) => console.error("pg:", error.message));
          return pool;
        })().catch((error) => {
          poolPromise = null;
          throw error;
        });
      }
      return (await poolPromise).query(sql, params);
    },
  };
  return createPgStore(db);
}
