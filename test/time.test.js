import assert from "node:assert/strict";
import test from "node:test";
import { fmt, fmtDelta, parse, pressureDelta } from "../lib/time.js";

test("tempos do caderno e do CSV", () => {
  assert.equal(parse("21.480"), 21480);
  assert.equal(parse("21,480"), 21480);
  assert.equal(parse("1:02.350"), 62350);
  assert.equal(parse("2:05.362"), 125362);
  assert.equal(parse("36.126"), 36126);
  assert.equal(parse(""), null);
  assert.equal(parse("abc"), null);
  assert.equal(fmt(125362), "2:05.362");
  assert.equal(fmt(21480), "21.480");
});

test("delta de pressão da chegada contra a saída", () => {
  assert.deepEqual(pressureDelta("20", "21,5"), { text: "Δ +1,5", changed: true });
  assert.deepEqual(pressureDelta("20,0", "19.5"), { text: "Δ −0,5", changed: true });
  assert.deepEqual(pressureDelta("18", "18"), { text: "Δ 0", changed: false });
  assert.deepEqual(pressureDelta("18", ""), { text: "", changed: false });
  assert.equal(fmtDelta(0), "Δ 0");
});
