import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createPgStore } from "../server/store.js";

// O SQL real do armazenamento, rodando num Postgres embutido (PGlite).
test("loja Postgres: upsert por updatedAt, tombstone, since, época e captura ao vivo", async () => {
  const db = new PGlite();
  const store = createPgStore(db);
  const epoch = await store.epoch();
  assert.equal(epoch, await createPgStore(db).epoch());

  await store.upsert([
    { id: "1", kind: "run", updatedAt: 100, deleted: false, data: { id: 1, laps: [], notes: "a", z: 1, b: { y: 1, x: 2 } } },
    { id: "meta", kind: "meta", updatedAt: 100, deleted: false, data: { hiddenKeys: ["k"] } },
  ]);
  let all = await store.changes(0);
  assert.equal(all.records.length, 2);
  assert.equal(all.records[0].data.notes, "a");
  assert.equal(typeof all.records[0].updatedAt, "number");

  await store.upsert([{ id: "1", kind: "run", updatedAt: 50, deleted: false, data: { id: 1, laps: [], notes: "velho" } }]);
  assert.equal((await store.changes(0)).records.find((r) => r.id === "1").data.notes, "a");

  await store.upsert([{ id: "1", kind: "run", updatedAt: 200, deleted: false, data: { id: 1, laps: [], notes: "novo" } }]);
  const since = all.rev;
  const delta = await store.changes(since);
  assert.equal(delta.records.length, 1);
  assert.equal(delta.records[0].data.notes, "novo");

  await store.upsert([{ id: "1", kind: "run", updatedAt: 200, deleted: true, data: null }]);
  all = await store.changes(0);
  const one = all.records.find((r) => r.id === "1");
  assert.equal(one.deleted, true);
  assert.equal(one.data, null);
  await store.upsert([{ id: "1", kind: "run", updatedAt: 150, deleted: false, data: { id: 1, laps: [] } }]);
  assert.equal((await store.changes(0)).records.find((r) => r.id === "1").deleted, true);
  assert.deepEqual((await store.changes(all.rev)).records, []);

  await store.upsert([{ id: "e2e-z", kind: "run", updatedAt: 1, deleted: false, data: { id: 1, laps: [] } }]);
  await store.purge(["e2e-z"]);
  assert.equal((await store.changes(0)).records.some((r) => r.id === "e2e-z"), false);

  await store.putLive("42", { sectors: { a: 1 }, laps: {}, pits: {} });
  await store.putLive("42", { sectors: { a: 1, b: 2 }, laps: {}, pits: {} });
  assert.deepEqual(Object.keys((await store.getLive("42")).sectors), ["a", "b"]);
  assert.equal(await store.getLive("nope"), null);
  await db.close();
});
