import assert from "node:assert/strict";
import test from "node:test";
import { crossWeight, formatCross, formatKg, totalWeight } from "../lib/weight.js";

test("Cross é (DD + TE) / soma × 100, com uma casa, e 50,0% é equilibrado", () => {
  const even = { wDE: "250", wDD: "250", wTE: "250", wTD: "250" };
  assert.equal(crossWeight(even), 50);
  assert.equal(formatCross(crossWeight(even)), "50,0%");
  const wedge = { wDE: "240", wDD: "270", wTE: "250", wTD: "240" };
  assert.equal(crossWeight(wedge), 52);
  assert.equal(formatCross(crossWeight(wedge)), "52,0%");
  const comma = { wDE: "262,5", wDD: "237,5", wTE: "250", wTD: "250" };
  assert.equal(formatCross(crossWeight(comma)), "48,8%");
});

test("Cross e peso total ficam vazios até existir o que falta", () => {
  assert.equal(crossWeight({ wDE: "250", wDD: "250", wTE: "250" }), null);
  assert.equal(formatCross(null), "–");
  assert.equal(crossWeight({ wDE: "0", wDD: "0", wTE: "0", wTD: "0" }), null);
  assert.equal(totalWeight({ wDE: "250", wDD: "250", wTE: "250", wTD: "250" }), null);
  assert.equal(formatKg(null), "–");
});

test("peso total é a soma dos 4 cantos com o peso do piloto", () => {
  const set = { wDE: "250", wDD: "250,5", wTE: "249,5", wTD: "250", piloto: "75" };
  assert.equal(totalWeight(set), 1075);
  assert.equal(formatKg(totalWeight(set)), "1075");
  assert.equal(formatKg(1075.4), "1075,4");
});
