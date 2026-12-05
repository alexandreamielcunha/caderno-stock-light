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
  assert.equal(next.ss[0].set.aD, "70");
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
