import assert from "node:assert/strict";
import test from "node:test";
import { createApp } from "../server/index.js";
import { createMemoryStore } from "../server/store.js";

async function boot(options = {}) {
  const store = createMemoryStore();
  const server = createApp({ store, syncKey: () => "chave-de-teste", ...options });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (body, key = "chave-de-teste") =>
    fetch(base + "/api/sync", {
      method: "POST",
      headers: { "content-type": "application/json", ...(key ? { "x-sync-key": key } : {}) },
      body: JSON.stringify(body),
    });
  return { store, server, base, post, close: () => new Promise((resolve) => server.close(resolve)) };
}
const rec = (id, updatedAt, extra = {}) => ({ id, kind: "run", updatedAt, deleted: false, data: { id: Number(id), laps: [], ...extra } });

test("sem chave ou com chave errada a API recusa", async () => {
  const t = await boot();
  try {
    assert.equal((await t.post({ records: [] }, "")).status, 401);
    assert.equal((await t.post({ records: [] }, "errada")).status, 401);
    assert.equal((await fetch(t.base + "/api/sync")).status, 405);
    assert.equal((await t.post({ records: [] })).status, 200);
  } finally {
    await t.close();
  }
});

test("sem SYNC_KEY ou sem banco a sincronização fica indisponível", async () => {
  const a = await boot({ syncKey: () => "" });
  const b = await boot({ store: null });
  try {
    assert.equal((await a.post({ records: [] })).status, 503);
    assert.equal((await b.post({ records: [] })).status, 503);
    assert.equal((await (await fetch(b.base + "/api/health")).json()).sync, false);
  } finally {
    await a.close();
    await b.close();
  }
});

test("cliente A grava, cliente B lê, exclusão propaga, registro velho não vence", async () => {
  const t = await boot();
  try {
    const first = await (await t.post({ since: 0, records: [rec("1", 100, { notes: "do A" }), rec("2", 100)] })).json();
    assert.equal(first.records.length, 2);
    const b = await (await t.post({ since: 0, epoch: first.epoch, records: [] })).json();
    assert.deepEqual(b.records.map((r) => r.id).sort(), ["1", "2"]);
    assert.equal(b.records.find((r) => r.id === "1").data.notes, "do A");
    // B exclui a 2; A (com since do último pull) recebe só a mudança.
    const del = await (await t.post({ since: b.rev, epoch: b.epoch, records: [{ id: "2", kind: "run", updatedAt: 200, deleted: true }] })).json();
    assert.equal(del.records.length, 1);
    assert.equal(del.records[0].deleted, true);
    // Um registro mais velho do A não ressuscita a saída.
    const stale = await (await t.post({ since: del.rev, epoch: del.epoch, records: [rec("2", 150)] })).json();
    assert.deepEqual(stale.records, []);
    const all = await (await t.post({ since: 0, records: [] })).json();
    assert.equal(all.records.find((r) => r.id === "2").deleted, true);
    // Época diferente força a leitura completa.
    const reset = await (await t.post({ since: 999, epoch: "outra", records: [] })).json();
    assert.equal(reset.records.length, 2);
  } finally {
    await t.close();
  }
});

test("registro inválido é recusado inteiro", async () => {
  const t = await boot();
  try {
    const res = await t.post({ records: [rec("1", 1), { id: "x y", kind: "run", updatedAt: 1, data: { laps: [] } }] });
    assert.equal(res.status, 400);
    assert.equal((await t.store.changes(0)).records.length, 0);
  } finally {
    await t.close();
  }
});

test("captura ao vivo guardada e lida de volta", async () => {
  const store = createMemoryStore();
  await store.putLive("123", { sectors: { a: 1 }, laps: {}, pits: {} });
  assert.deepEqual((await store.getLive("123")).sectors, { a: 1 });
  assert.equal(await store.getLive("999"), null);
});

test("purge só apaga de vez ids de teste e-2-e", async () => {
  const t = await boot();
  try {
    await t.post({ records: [rec("e2e-1", 10), rec("77", 10)] });
    assert.equal((await t.post({ purge: ["77"] })).status, 400);
    assert.equal((await t.post({ purge: ["e2e-1"] })).status, 200);
    assert.deepEqual((await t.store.changes(0)).records.map((r) => r.id), ["77"]);
    assert.equal((await t.post({ purge: ["e2e-x"] }, "")).status, 401);
  } finally {
    await t.close();
  }
});
