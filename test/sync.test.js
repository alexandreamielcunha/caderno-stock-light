import assert from "node:assert/strict";
import test from "node:test";
import { migrate } from "../lib/migrate.js";
import { applyRemote, canon, cleanRecord, isBlankRun, markPushed, outbox, runHash, stamp, wins } from "../lib/sync.js";
import { createMemoryStore } from "../server/store.js";

/** Um aparelho: caderno + estado de sincronização, falando com a mesma loja do servidor. */
function device(S0, clock) {
  const S = migrate(S0 || { ss: [] });
  const track = { rev: 0, epoch: "", pushed: {}, hashes: {}, offset: 0, pulls: 0 };
  return {
    S,
    track,
    edit(fn) {
      fn(S);
      stamp(S, track, clock.tick());
    },
    touch: () => stamp(S, track, clock.tick()),
    async sync(store, { full = true } = {}) {
      stamp(S, track, clock.tick());
      const sent = outbox(S, track.pushed);
      const clean = sent.map((r) => cleanRecord(r, clock.now()));
      await store.upsert(clean);
      const changes = await store.changes(full ? 0 : track.rev);
      markPushed(track, sent);
      track.epoch = await store.epoch();
      const changed = applyRemote(S, track, changes.records, clock.tick());
      track.rev = changes.rev;
      stamp(S, track, clock.tick());
      return changed;
    },
  };
}
const clock = () => {
  let t = 1_800_000_000_000;
  return { tick: () => (t += 1000), now: () => t };
};
const run = (id, extra = {}) => ({ id, name: "Saída " + id, set: { pDD: "18" }, final: {}, notes: "", laps: [], ...extra });

test("wins: o mais novo vence e a exclusão vence o empate", () => {
  assert.equal(wins({ updatedAt: 2 }, { updatedAt: 1 }), true);
  assert.equal(wins({ updatedAt: 1 }, { updatedAt: 2 }), false);
  assert.equal(wins({ updatedAt: 5, deleted: true }, { updatedAt: 5, deleted: false }), true);
  assert.equal(wins({ updatedAt: 5, deleted: false }, { updatedAt: 5, deleted: true }), false);
  assert.equal(wins({ updatedAt: 1 }, undefined), true);
});

test("canon ignora a ordem das chaves (jsonb reordena)", () => {
  assert.equal(canon({ b: 1, a: { d: 2, c: 3 } }), canon({ a: { c: 3, d: 2 }, b: 1 }));
  assert.equal(runHash({ id: 1, updatedAt: 9, x: 1 }), runHash({ x: 1, id: 1, updatedAt: 1 }));
});

test("migração dá id e updatedAt a saídas antigas e mantém o resto", () => {
  const old = { ss: [{ set: { pDD: "18" }, laps: [{ t: [1, 2, 3] }] }, { id: 1_700_000_000_000, set: {} }, { id: 1_700_000_000_000, set: {} }], cur: 1_700_000_000_000 };
  const next = migrate(old);
  const ids = next.ss.map((s) => String(s.id));
  assert.equal(new Set(ids).size, 3);
  assert.ok(next.ss.every((s) => Number.isFinite(s.updatedAt)));
  assert.equal(next.ss[1].updatedAt, 1_700_000_000_000);
  assert.deepEqual(next.tomb, {});
  assert.equal(next.ss[0].laps.length, 1);
  assert.equal(next.ss[0].set.pDD, "18");
});

test("aparelho A salva uma saída e o B enxerga", async () => {
  const c = clock();
  const store = createMemoryStore();
  const A = device({ ss: [run(10)], cur: 10 }, c);
  const B = device({ ss: [], cur: 0 }, c);
  await A.sync(store);
  assert.equal(await B.sync(store), true);
  assert.equal(B.S.ss.length, 1);
  assert.equal(B.S.ss[0].set.pDD, "18");
});

test("primeira conexão une as saídas dos dois aparelhos, sem duplicar ao sincronizar de novo", async () => {
  const c = clock();
  const store = createMemoryStore();
  const phone = device({ ss: [run(11, { notes: "celular" })], cur: 11 }, c);
  const pc = device({ ss: [run(12, { notes: "computador" })], cur: 12 }, c);
  await phone.sync(store);
  await pc.sync(store);
  await phone.sync(store);
  for (let i = 0; i < 3; i++) {
    await phone.sync(store);
    await pc.sync(store);
  }
  for (const d of [phone, pc]) {
    assert.deepEqual(d.S.ss.map((s) => s.notes), ["celular", "computador"]);
  }
  assert.equal(store._rows.size, 2);
});

test("último a editar vence, nos dois sentidos", async () => {
  const c = clock();
  const store = createMemoryStore();
  const A = device({ ss: [run(20)], cur: 20 }, c);
  const B = device({ ss: [], cur: 0 }, c);
  await A.sync(store);
  await B.sync(store);
  A.edit((S) => { S.ss[0].notes = "A"; });
  B.edit((S) => { S.ss[0].notes = "B depois"; });
  await A.sync(store);
  await B.sync(store);
  await A.sync(store);
  assert.equal(A.S.ss[0].notes, "B depois");
  assert.equal(B.S.ss[0].notes, "B depois");
});

test("exclusão vira tombstone, propaga e não ressuscita", async () => {
  const c = clock();
  const store = createMemoryStore();
  const A = device({ ss: [run(30), run(31)], cur: 30 }, c);
  const B = device({ ss: [], cur: 0 }, c);
  await A.sync(store);
  await B.sync(store);
  assert.equal(B.S.ss.length, 2);
  A.edit((S) => { S.ss = S.ss.filter((s) => s.id !== 30); });
  assert.ok(A.S.tomb["30"] > 0);
  await A.sync(store);
  await B.sync(store);
  assert.deepEqual(B.S.ss.map((s) => s.id), [31]);
  assert.ok(B.S.tomb["30"] > 0);
  // B ainda tem o tombstone: sincronizar de novo não traz a saída de volta.
  await B.sync(store);
  await A.sync(store);
  assert.deepEqual(A.S.ss.map((s) => s.id), [31]);
  assert.equal(store._rows.get("30").deleted, true);
});

test("edição posterior à exclusão ressuscita a saída (último vence)", async () => {
  const c = clock();
  const store = createMemoryStore();
  const A = device({ ss: [run(40)], cur: 40 }, c);
  const B = device({ ss: [], cur: 0 }, c);
  await A.sync(store);
  await B.sync(store);
  A.edit((S) => { S.ss = []; });
  await A.sync(store);
  B.edit((S) => { S.ss[0].notes = "voltei"; });
  await B.sync(store);
  await A.sync(store);
  assert.equal(A.S.ss[0]?.notes, "voltei");
  assert.equal(A.S.tomb["40"], undefined);
});

test("saída vazia criada sozinha some quando chegam dados reais, e a vazia não vai ao servidor", async () => {
  const c = clock();
  const store = createMemoryStore();
  const A = device({ ss: [run(50, { notes: "dados" })], cur: 50 }, c);
  await A.sync(store);
  const B = device({ ss: [{ id: 51, name: "Saída 1", set: {}, final: {}, notes: "", laps: [], seed: true }], cur: 51 }, c);
  assert.equal(isBlankRun(B.S.ss[0]), true);
  await B.sync(store);
  assert.deepEqual(B.S.ss.map((s) => s.id), [50]);
  assert.equal(store._rows.has("51"), false);
  assert.equal(B.S.cur, 50);
});

test("mesma volta importada em dois aparelhos vira uma saída só", async () => {
  const c = clock();
  const store = createMemoryStore();
  const lap = (n) => ({ key: `s:7:${n}`, lap: n, t: [1, 2, 3] });
  const A = device({ ss: [run(60, { autoKey: "s:7:from:2", laps: [lap(2), lap(3)] })], cur: 60 }, c);
  const B = device({ ss: [run(61, { autoKey: "s:7:from:2", laps: [lap(2), lap(4)] })], cur: 61 }, c);
  await A.sync(store);
  await B.sync(store);
  await A.sync(store);
  await B.sync(store);
  for (const d of [A, B]) {
    assert.equal(d.S.ss.length, 1);
    assert.deepEqual(d.S.ss[0].laps.map((l) => l.lap), [2, 3, 4]);
  }
});

test("metadados do caderno (voltas apagadas) sincronizam", async () => {
  const c = clock();
  const store = createMemoryStore();
  const A = device({ ss: [run(70)], cur: 70, hiddenKeys: [] }, c);
  const B = device({ ss: [], cur: 0, hiddenKeys: [] }, c);
  await A.sync(store);
  A.edit((S) => { S.hiddenKeys.push("s:7:3"); });
  await A.sync(store);
  await B.sync(store);
  assert.deepEqual(B.S.hiddenKeys, ["s:7:3"]);
});

test("cleanRecord rejeita lixo e limita relógio no futuro", () => {
  const now = 1_800_000_000_000;
  assert.equal(cleanRecord({ id: "../x", kind: "run", updatedAt: 1, data: { laps: [] } }, now), null);
  assert.equal(cleanRecord({ id: "1", kind: "run", updatedAt: 1, data: {} }, now), null);
  assert.equal(cleanRecord({ id: "meta", kind: "run", updatedAt: 1, data: { laps: [] } }, now), null);
  assert.equal(cleanRecord({ id: "1", kind: "run", updatedAt: "x", data: { laps: [] } }, now), null);
  const far = cleanRecord({ id: "1", kind: "run", updatedAt: now * 2, data: { laps: [] } }, now);
  assert.equal(far.updatedAt, now + 10 * 60 * 1000);
  assert.deepEqual(cleanRecord({ id: "1", kind: "run", updatedAt: 5, deleted: true }, now), { id: "1", kind: "run", updatedAt: 5, deleted: true, data: null });
});

test("só expandir a altura antiga não carimba updatedAt nem reenvia a saída", () => {
  const oldRun = { id: 80, name: "Saída 80", set: { aD: "70", aT: "80", pDD: "18", jogo: "", nVoltas: "" }, final: {}, notes: "", laps: [], updatedAt: 100 };
  const S = migrate({ ss: [JSON.parse(JSON.stringify(oldRun))], cur: 80 });
  assert.equal(S.ss[0].set.aDD, "70");
  assert.equal(S.ss[0].set.aDE, "70");
  assert.equal(S.ss[0].set.aTD, "80");
  assert.equal(S.ss[0].set.aTE, "80");
  const track = { hashes: { 80: runHash(oldRun) }, pushed: { 80: 100 }, metaHash: undefined };
  stamp(S, track, 200);
  assert.equal(S.ss[0].updatedAt, 100);
  assert.equal(track.hashes[80], runHash(S.ss[0]));
  assert.equal(outbox(S, track.pushed).length, 0);
});

test("cantos de altura já diferentes são uma edição de verdade e sobem no sync", () => {
  const pre = { id: 81, name: "Saída 81", set: { aD: "70", aT: "80", jogo: "", nVoltas: "" }, final: {}, notes: "", laps: [], updatedAt: 100 };
  const S = migrate({ ss: [JSON.parse(JSON.stringify(pre))], cur: 81 });
  S.ss[0].set.aDE = "72";
  const track = { hashes: { 81: runHash(pre) }, pushed: { 81: 100 } };
  stamp(S, track, 200);
  assert.equal(S.ss[0].updatedAt, 200);
  assert.equal(outbox(S, track.pushed).length, 1);
});

test("registro remoto com altura antiga chega expandida, sem sobrescrever canto já preenchido", () => {
  const S = migrate({ ss: [], cur: 0 });
  const track = { hashes: {}, pushed: {} };
  applyRemote(S, track, [{
    id: "90",
    kind: "run",
    updatedAt: 50,
    deleted: false,
    data: { id: 90, name: "Saída 90", set: { aD: "70", aT: "80", aDD: "71" }, final: {}, notes: "", laps: [] },
  }], 60);
  assert.equal(S.ss[0].set.aDD, "71");
  assert.equal(S.ss[0].set.aDE, "70");
  assert.equal(S.ss[0].set.aTD, "80");
  assert.equal(S.ss[0].set.aTE, "80");
  assert.equal(S.ss[0].set.aD, undefined);
  assert.equal(S.ss[0].updatedAt, 50);
});

test("dois aparelhos com a mesma altura antiga sincronizam sem um apagar o outro", async () => {
  const c = clock();
  const store = createMemoryStore();
  const old = run(91, { set: { aD: "70", aT: "80", pDD: "18" }, updatedAt: 1_800_000_000_000 });
  const A = device({ ss: [JSON.parse(JSON.stringify(old))], cur: 91 }, c);
  const B = device({ ss: [JSON.parse(JSON.stringify(old))], cur: 91 }, c);
  await A.sync(store);
  await B.sync(store);
  await A.sync(store);
  assert.equal(A.S.ss[0].updatedAt, B.S.ss[0].updatedAt);
  assert.equal(A.S.ss[0].set.aDD, "70");
  assert.equal(B.S.ss[0].set.aDE, "70");
  assert.equal(A.S.ss[0].set.aTD, "80");
  assert.equal(B.S.ss[0].set.aTE, "80");
});

test("só expandir a convergência antiga não carimba updatedAt nem reenvia a saída", () => {
  const oldRun = { id: 82, name: "Saída 82", set: { vD: "2", vT: "3", aD: "70", aT: "80", pDD: "18", jogo: "", nVoltas: "" }, final: {}, notes: "", laps: [], updatedAt: 100 };
  const S = migrate({ ss: [JSON.parse(JSON.stringify(oldRun))], cur: 82 });
  assert.equal(S.ss[0].set.vDD, "2");
  assert.equal(S.ss[0].set.vTE, "3");
  const track = { hashes: { 82: runHash(oldRun) }, pushed: { 82: 100 }, metaHash: undefined };
  stamp(S, track, 200);
  assert.equal(S.ss[0].updatedAt, 100);
  assert.equal(outbox(S, track.pushed).length, 0);
});

test("pesos e piloto sobem no sync como o restante do setup", async () => {
  const c = clock();
  const store = createMemoryStore();
  const A = device({ ss: [run(92, { set: { wDE: "250", wDD: "260", wTE: "240", wTD: "250", piloto: "78" } })], cur: 92 }, c);
  const B = device({ ss: [], cur: 0 }, c);
  await A.sync(store);
  await B.sync(store);
  assert.equal(B.S.ss[0].set.wDD, "260");
  assert.equal(B.S.ss[0].set.piloto, "78");
  assert.equal(B.S.ss[0].set.wTE, "240");
});
