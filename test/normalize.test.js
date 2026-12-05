import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { blankState, lapsForCar, mergeWindow, packCar } from "../server/normalize.js";

test("janela real da Griiip vira volta com 3 trechos", async () => {
  const sample = JSON.parse(await readFile(new URL("../fixtures/griiip-live-window.json", import.meta.url), "utf8"));
  const state = mergeWindow(blankState(), sample);
  const { car, laps } = lapsForCar(state, "1");
  assert.equal(car.name, "Raúl Hernando");
  const packed = packCar("griiip:20341", "1", car.name, laps, [], { markPartial: true });
  const imported = packed.stints.flatMap((s) => s.laps);
  assert.ok(imported.some((l) => l.lap === 11 && l.t.reduce((a, b) => a + b, 0) === 84657));
  assert.ok(packed.excluded.some((e) => e.lap === 10) || packed.partial?.lap === 10);
});

test("duas janelas seguidas não perdem trecho", () => {
  const state = mergeWindow(blankState(), {
    participants: [{ carNumber: "7", displayName: "Teste", pid: 1 }],
    sectors: [
      { pid: 1, carNumber: "7", lapNumber: 2, sectorNumber: 1, sectorTimeMillis: 40000 },
      { pid: 1, carNumber: "7", lapNumber: 2, sectorNumber: 2, sectorTimeMillis: 35000 },
    ],
    laps: [],
    pitIns: [],
  });
  mergeWindow(state, {
    sectors: [
      { pid: 1, carNumber: "7", lapNumber: 2, sectorNumber: 3, sectorTimeMillis: 50000 },
    ],
  });
  const { laps } = lapsForCar(state, "7");
  const packed = packCar("griiip:1", "7", "Teste", laps, []);
  assert.equal(packed.stints.length, 1);
  assert.deepEqual(packed.stints[0].laps[0].t, [40000, 35000, 50000]);
});
