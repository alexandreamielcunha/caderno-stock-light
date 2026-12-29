import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createApp } from "../server/index.js";
import { cutoverToNeon, CUTOVER_TABLE } from "../server/neon-cutover.js";
import { createPgStore, openStoreForService, openStoreFromEnv } from "../server/store.js";

function wrap(db) {
  return {
    query: (sql, params) => db.query(sql, params),
    connect: async () => ({
      query: (sql, params) => db.query(sql, params),
      release() {},
    }),
    end: async () => {},
  };
}

async function seedSource(db) {
  const store = createPgStore(db);
  const epoch = await store.epoch();
  await store.upsert([
    { id: "1", kind: "run", updatedAt: 100, deleted: false, data: { notes: "a", n: 1 } },
    { id: "2", kind: "run", updatedAt: 150, deleted: true, data: null },
  ]);
  await store.upsert([{ id: "1", kind: "run", updatedAt: 200, deleted: false, data: { notes: "b", n: 2 } }]);
  await store.putLive("42", { sectors: { a: 1 }, laps: {}, pits: {} });
  await store.putChamp("locks", { 1: { order: [17, 98] } });
  await db.query(
    `INSERT INTO live_state (session_id, data, updated_at) VALUES ('ts', '{}'::jsonb, '2026-01-02 03:04:05.678+00')
     ON CONFLICT (session_id) DO UPDATE SET updated_at = EXCLUDED.updated_at`,
  );
  await db.query("CREATE TABLE extra_notes (id text PRIMARY KEY, body text NOT NULL)");
  await db.query("INSERT INTO extra_notes (id, body) VALUES ('n1', 'caderno')");
  return { store, epoch };
}

async function dump(db) {
  const tables = ["records", "info", "live_state", "champ", "extra_notes"];
  const out = {};
  for (const table of tables) {
    const exists = await db.query("SELECT to_regclass($1) AS oid", [`public.${table}`]);
    if (!exists.rows[0].oid) {
      out[table] = null;
      continue;
    }
    out[table] = (await db.query(`SELECT * FROM ${table} ORDER BY 1`)).rows;
  }
  const seq = await db.query("SELECT to_regclass('public.records_rev') AS oid");
  out.records_rev = seq.rows[0].oid ? (await db.query("SELECT last_value, is_called FROM records_rev")).rows[0] : null;
  return out;
}

function silentLog() {
  const lines = [];
  return {
    lines,
    log: (...args) => lines.push(args),
    error: (...args) => lines.push(args),
  };
}

test("sem NEON_DATABASE_URL o armazenamento continua o de DATABASE_URL", async () => {
  assert.equal(openStoreFromEnv({}), null);
  const opened = await openStoreForService({});
  assert.equal(opened.store, null);
  assert.equal(opened.backend, null);
});

test("copia records, info, live_state, champ e tabelas extras, com rev, época, timestamps e records_rev", async () => {
  const sourceRaw = new PGlite();
  const destRaw = new PGlite();
  const source = wrap(sourceRaw);
  const dest = wrap(destRaw);
  const { epoch } = await seedSource(source);
  const before = await dump(source);
  const log = silentLog();
  const result = await cutoverToNeon({ source, dest, log });
  assert.equal(result.ok, true);
  assert.equal(result.already, false);
  assert.deepEqual(result.counts, { champ: 1, extra_notes: 1, info: 1, live_state: 2, records: 2 });
  assert.equal(log.lines[0][0], "neon: migração concluída");
  assert.deepEqual(log.lines[0][1], result.counts);

  const after = await dump(dest);
  assert.deepEqual(after.records, before.records);
  assert.deepEqual(after.info, before.info);
  assert.equal(after.info[0].v, epoch);
  assert.deepEqual(after.champ, before.champ);
  assert.deepEqual(after.extra_notes, before.extra_notes);
  assert.equal(after.live_state.find((row) => row.session_id === "ts").updated_at.toISOString(), "2026-01-02T03:04:05.678Z");
  assert.deepEqual(
    after.live_state.map((row) => ({ session_id: row.session_id, data: row.data, updated_at: row.updated_at.toISOString() })),
    before.live_state.map((row) => ({ session_id: row.session_id, data: row.data, updated_at: row.updated_at.toISOString() })),
  );
  assert.equal(String(after.records_rev.last_value), String(before.records_rev.last_value));
  assert.equal(!!after.records_rev.is_called, !!before.records_rev.is_called);
  assert.deepEqual(await dump(source), before);

  const destStore = createPgStore(dest);
  assert.equal(await destStore.epoch(), epoch);
  await destStore.upsert([{ id: "3", kind: "run", updatedAt: 300, deleted: false, data: { notes: "c" } }]);
  const next = (await dest.query("SELECT rev FROM records WHERE id = '3'")).rows[0];
  assert.equal(Number(next.rev), Number(before.records_rev.last_value) + 1);

  await sourceRaw.close();
  await destRaw.close();
});

test("segunda migração é idempotente e não sobrescreve dados novos no Neon", async () => {
  const sourceRaw = new PGlite();
  const destRaw = new PGlite();
  const source = wrap(sourceRaw);
  const dest = wrap(destRaw);
  await seedSource(source);
  await cutoverToNeon({ source, dest, log: silentLog() });
  await dest.query("UPDATE records SET data = '{\"notes\":\"neon\"}'::jsonb WHERE id = '1'");
  await source.query("UPDATE records SET data = '{\"notes\":\"render-novo\"}'::jsonb WHERE id = '1'");
  const log = silentLog();
  const again = await cutoverToNeon({ source, dest, log });
  assert.equal(again.already, true);
  assert.equal(log.lines[0][0], "neon: migração já concluída; usando Neon");
  const row = (await dest.query("SELECT data FROM records WHERE id = '1'")).rows[0];
  const data = typeof row.data === "string" ? JSON.parse(row.data) : row.data;
  assert.equal(data.notes, "neon");
  await sourceRaw.close();
  await destRaw.close();
});

test("depois da troca o serviço segue no Neon mesmo sem o banco Render", async () => {
  const sourceRaw = new PGlite();
  const destRaw = new PGlite();
  const source = wrap(sourceRaw);
  const dest = wrap(destRaw);
  const { epoch } = await seedSource(source);
  const first = await openStoreForService(
    { NEON_DATABASE_URL: "postgresql://neon.example/db", DATABASE_URL: "postgresql://render.example/db" },
    { neonDb: dest, renderDb: source, log: silentLog() },
  );
  assert.equal(first.backend, "neon");
  assert.equal(await first.store.epoch(), epoch);

  const gone = {
    query: async () => {
      throw new Error("render expirado");
    },
    connect: async () => {
      throw new Error("render expirado");
    },
    end: async () => {},
  };
  const second = await openStoreForService(
    { NEON_DATABASE_URL: "postgresql://neon.example/db", DATABASE_URL: "postgresql://render.example/db" },
    { neonDb: dest, renderDb: gone, log: silentLog() },
  );
  assert.equal(second.backend, "neon");
  assert.equal(await second.store.epoch(), epoch);
  assert.equal((await second.store.changes(0)).records.length, 2);
  await sourceRaw.close();
  await destRaw.close();
});

test("falha na cópia não usa Neon vazio e volta ao Render", async () => {
  const sourceRaw = new PGlite();
  const destRaw = new PGlite();
  const source = wrap(sourceRaw);
  const dest = wrap(destRaw);
  const { epoch } = await seedSource(source);
  const before = await dump(source);
  const failing = {
    query: (...args) => dest.query(...args),
    connect: async () => {
      const client = await dest.connect();
      return {
        query: async (sql, params) => {
          if (/INSERT INTO "champ"/i.test(sql) || /INSERT INTO champ/i.test(sql)) throw new Error("disco cheio");
          return client.query(sql, params);
        },
        release: () => client.release(),
      };
    },
    end: async () => {},
  };
  const log = silentLog();
  const opened = await openStoreForService(
    { NEON_DATABASE_URL: "postgresql://neon.example/db", DATABASE_URL: "postgresql://render.example/db" },
    { neonDb: failing, renderDb: source, log },
  );
  assert.equal(opened.backend, "render");
  assert.equal(opened.migration.ok, false);
  assert.equal(await opened.store.epoch(), epoch);
  assert.deepEqual(await dump(source), before);
  const marker = await dest.query("SELECT to_regclass($1) AS oid", [`public.${CUTOVER_TABLE}`]);
  if (marker.rows[0].oid) {
    assert.equal((await dest.query(`SELECT * FROM ${CUTOVER_TABLE}`)).rows.length, 0);
  }
  const destRecords = await dest.query("SELECT to_regclass('public.records') AS oid");
  if (destRecords.rows[0].oid) {
    assert.equal((await dest.query("SELECT * FROM records")).rows.length, 0);
  }
  assert.match(String(log.lines.at(-1)[0]), /usando o banco Render/);
  assert.doesNotMatch(JSON.stringify(log.lines), /postgresql:\/\//);
  await sourceRaw.close();
  await destRaw.close();
});

test("health informa o backend sem consultar o banco", async () => {
  let hits = 0;
  const store = {
    epoch: async () => {
      hits += 1;
      throw new Error("health não deve ler o banco");
    },
  };
  const server = createApp({ store, syncKey: () => "k", backend: "neon" });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const body = await (await fetch(`http://127.0.0.1:${server.address().port}/api/health`)).json();
    assert.deepEqual(body, { ok: true, sync: true, backend: "neon" });
    assert.equal(hits, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("sem backend o health permanece igual ao de hoje", async () => {
  const server = createApp({ store: null, syncKey: () => "" });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const body = await (await fetch(`http://127.0.0.1:${server.address().port}/api/health`)).json();
    assert.deepEqual(body, { ok: true, sync: false });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
