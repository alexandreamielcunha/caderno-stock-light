import assert from "node:assert/strict";
import test from "node:test";
import { migrate } from "../lib/migrate.js";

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
  assert.equal(next.ss[0].laps.length, 1);
  assert.deepEqual(next.hiddenKeys, []);
  assert.equal(next.follow.auto, false);
});
