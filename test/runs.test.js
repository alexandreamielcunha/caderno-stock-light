import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { splitStints } from "../lib/runs.js";
import { parseAudace } from "../server/csv.js";

test("saídas do carro 7 no treino de Brasília", async () => {
  const text = await readFile(new URL("../fixtures/brasilia-t2-laps.csv", import.meta.url), "utf8");
  const { cars } = parseAudace(text);
  const car = cars.find((c) => c.number === "7");
  const { stints, excluded } = splitStints(car.laps);
  const groups = stints.map((s) => s.laps.map((l) => l.lap));
  assert.deepEqual(groups[0], [2, 3, 4, 5, 6, 7]);
  assert.ok(groups.length >= 2);
  assert.ok(excluded.some((e) => e.lap === 1 && e.reasons.includes("trecho")));
  assert.ok(excluded.some((e) => e.lap === 9));
  for (const stint of stints) {
    for (const lap of stint.laps) assert.equal(lap.t.filter((x) => x > 0).length, 3);
  }
});

test("volta de box marcada pela cronometragem abre outra saída", () => {
  const laps = [1, 2, 3, 4].map((lap) => ({ lap, t: [10000, 10000, 10000] }));
  const { stints, excluded } = splitStints(laps, { pitLaps: [2] });
  assert.deepEqual(stints.map((s) => s.laps.map((l) => l.lap)), [[1], [3, 4]]);
  assert.deepEqual(excluded.map((e) => e.lap), [2]);
});

test("volta completa muito mais lenta também separa", () => {
  const laps = [
    { lap: 1, t: [20000, 20000, 20000] },
    { lap: 2, t: [20000, 20000, 80000] },
    { lap: 3, t: [20000, 20000, 20000] },
  ];
  const { stints } = splitStints(laps);
  assert.deepEqual(stints.map((s) => s.from), [1, 3]);
});
