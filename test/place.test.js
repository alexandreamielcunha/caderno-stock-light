import assert from "node:assert/strict";
import test from "node:test";
import { applyImport } from "../lib/place.js";

function incoming(stints) {
  return { sessionId: "demo:brasilia-t2", car: "7", carName: "KOENIGKAN", stints };
}

test("não duplica volta e copia só o setup inicial", () => {
  const state = {
    ss: [{ id: 1, name: "Saída 1", set: { pDD: "20" }, final: { pDD: "22", tDD: "80" }, notes: "pista fria", laps: [] }],
    cur: 1,
    hiddenKeys: [],
  };
  const stints = [
    { key: "demo:brasilia-t2:7:from:2", from: 2, to: 3, laps: [{ key: "demo:brasilia-t2:7:2", lap: 2, t: [1, 2, 3] }, { key: "demo:brasilia-t2:7:3", lap: 3, t: [1, 2, 4] }] },
    { key: "demo:brasilia-t2:7:from:10", from: 10, to: 10, laps: [{ key: "demo:brasilia-t2:7:10", lap: 10, t: [5, 5, 5] }] },
  ];
  const first = applyImport(state, incoming(stints));
  assert.equal(first.added, 3);
  assert.equal(first.created, 1);
  assert.equal(state.ss[0].set.pDD, "20");
  assert.equal(state.ss[0].final.pDD, "22");
  assert.equal(state.ss[0].notes, "pista fria");
  assert.equal(state.ss[1].set.pDD, "20");
  assert.deepEqual(state.ss[1].final, {});
  const again = applyImport(state, incoming(stints));
  assert.equal(again.added, 0);
  assert.equal(state.ss[0].laps.length, 2);
  assert.equal(state.ss[1].laps.length, 1);
});

test("volta apagada não volta na atualização", () => {
  const state = { ss: [{ id: 1, name: "Saída 1", set: {}, final: {}, notes: "", laps: [] }], cur: 1, hiddenKeys: ["demo:brasilia-t2:7:2"] };
  const stints = [{ key: "k", from: 2, to: 3, laps: [{ key: "demo:brasilia-t2:7:2", lap: 2, t: [1, 1, 1] }, { key: "demo:brasilia-t2:7:3", lap: 3, t: [2, 2, 2] }] }];
  const placed = applyImport(state, incoming(stints));
  assert.equal(placed.skipped, 1);
  assert.equal(placed.added, 1);
  assert.deepEqual(state.ss[0].laps.map((l) => l.lap), [3]);
});
