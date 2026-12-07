import assert from "node:assert/strict";
import test from "node:test";
import { migrate, nextRunSet } from "../lib/migrate.js";

test("caderno antigo ganha setup final vazio e guarda a temperatura se ela estava no acerto", () => {
  const old = {
    ss: [{ id: 5, name: "Saída 1", set: { pDD: "18,5", aD: "70", tDD: "82" }, notes: "ok", laps: [{ t: [1000, 2000, 3000] }] }],
    cur: 5,
  };
  const next = migrate(old);
  assert.equal(next.ss[0].set.pDD, "18,5");
  assert.equal(next.ss[0].set.aD, undefined);
  assert.equal(next.ss[0].set.aDD, "70");
  assert.equal(next.ss[0].set.aDE, "70");
  assert.equal(next.ss[0].set.aTD, undefined);
  assert.equal(next.ss[0].set.aTE, undefined);
  assert.equal(next.ss[0].set.tDD, undefined);
  assert.equal(next.ss[0].final.tDD, "82");
  assert.equal(next.ss[0].final.pDD, undefined);
  assert.equal(next.ss[0].set.jogo, "");
  assert.equal(next.ss[0].set.nVoltas, "");
  assert.equal(next.ss[0].laps.length, 1);
  assert.deepEqual(next.hiddenKeys, []);
  assert.equal(next.follow.auto, false);
});

test("caderno já com Set e Voltas não perde esses campos na migração", () => {
  const next = migrate({
    ss: [{ id: 1, set: { jogo: "S3", nVoltas: 8, pDD: "19" }, final: {}, laps: [] }],
    cur: 1,
  });
  assert.equal(next.ss[0].set.jogo, "S3");
  assert.equal(next.ss[0].set.nVoltas, "8");
  assert.equal(next.ss[0].set.pDD, "19");
});

test("saída nova copia o Set e soma as voltas do mesmo jogo", () => {
  const prev = { set: { jogo: "Jogo 2", nVoltas: "8", pDD: "18,5" }, laps: [{ t: [1, 2, 3] }, { t: [1, 2, 3] }, { t: [1, 2, 3] }] };
  const set = nextRunSet(prev);
  assert.equal(set.jogo, "Jogo 2");
  assert.equal(set.nVoltas, "11");
  assert.equal(set.pDD, "18,5");
});

test("sem saída anterior o setup começa vazio", () => {
  assert.deepEqual(nextRunSet(null), {});
});

test("Voltas inválidas ou vazias entram como zero na soma", () => {
  const set = nextRunSet({ set: { jogo: "S3", nVoltas: "abc" }, laps: [{ t: [1, 2, 3] }] });
  assert.equal(set.nVoltas, "1");
});

test("altura antiga dianteira/traseira vira os quatro cantos", () => {
  const next = migrate({
    ss: [{ id: 1, set: { aD: "70", aT: "80", pDD: "18" }, final: {}, laps: [] }],
    cur: 1,
  });
  assert.equal(next.ss[0].set.aDD, "70");
  assert.equal(next.ss[0].set.aDE, "70");
  assert.equal(next.ss[0].set.aTD, "80");
  assert.equal(next.ss[0].set.aTE, "80");
  assert.equal(next.ss[0].set.aD, undefined);
  assert.equal(next.ss[0].set.aT, undefined);
});

test("migração da altura não sobrescreve canto que já tem valor e é idempotente", () => {
  const once = migrate({
    ss: [{ id: 1, set: { aD: "70", aDD: "71", aT: "80" }, final: {}, laps: [] }],
    cur: 1,
  });
  assert.equal(once.ss[0].set.aDD, "71");
  assert.equal(once.ss[0].set.aDE, "70");
  assert.equal(once.ss[0].set.aTD, "80");
  assert.equal(once.ss[0].set.aTE, "80");
  const twice = migrate(JSON.parse(JSON.stringify(once)));
  assert.deepEqual(twice.ss[0].set, once.ss[0].set);
});

test("convergência antiga dianteira/traseira vira os quatro cantos", () => {
  const next = migrate({
    ss: [{ id: 1, set: { vD: "2", vT: "3", aD: "70" }, final: {}, laps: [] }],
    cur: 1,
  });
  assert.equal(next.ss[0].set.vDD, "2");
  assert.equal(next.ss[0].set.vDE, "2");
  assert.equal(next.ss[0].set.vTD, "3");
  assert.equal(next.ss[0].set.vTE, "3");
  assert.equal(next.ss[0].set.vD, undefined);
  assert.equal(next.ss[0].set.vT, undefined);
  assert.equal(next.ss[0].set.aDD, "70");
  assert.equal(next.ss[0].set.aDE, "70");
});

test("migração da convergência não sobrescreve canto que já tem valor", () => {
  const next = migrate({
    ss: [{ id: 1, set: { vD: "2", vDD: "2,5", vT: "3" }, final: {}, laps: [] }],
    cur: 1,
  });
  assert.equal(next.ss[0].set.vDD, "2,5");
  assert.equal(next.ss[0].set.vDE, "2");
  assert.equal(next.ss[0].set.vTD, "3");
  assert.equal(next.ss[0].set.vTE, "3");
});
