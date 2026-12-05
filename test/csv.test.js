import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { parseAudace } from "../server/csv.js";

test("CSV oficial de Brasília, treino 2", async () => {
  const text = await readFile(new URL("../fixtures/brasilia-t2-laps.csv", import.meta.url), "utf8");
  const { cars } = parseAudace(text);
  const car = cars.find((c) => c.number === "7");
  assert.ok(car);
  assert.match(car.name, /KOENIGKAN/);
  assert.ok(cars.length >= 10);
  const flying = car.laps.filter((l) => l.t.every((x) => x > 0));
  assert.ok(flying.length >= 5);
  for (const lap of flying) {
    const sum = lap.t[0] + lap.t[1] + lap.t[2];
    assert.ok(Math.abs(sum - lap.lapTime) <= 2, `volta ${lap.lap}: ${sum} vs ${lap.lapTime}`);
  }
  const lap2 = car.laps.find((l) => l.lap === 2);
  assert.deepEqual(lap2.t, [40064, 35318, 49980]);
  assert.equal(lap2.lapTime, 125362);
});
