import assert from "node:assert/strict";
import test from "node:test";
import { audaceCatalog } from "../server/audace.js";
import { stockLightSeries, stockLightSchedule } from "../server/griiip.js";
import { sessionDetail, sessionLaps } from "../server/sessions.js";

const UA = { headers: { accept: "application/json", "user-agent": "CadernoStockLight" } };

test("Griiip: Stock Light é a série 276 e a etapa de Brasília tem 3 trechos", { timeout: 40000 }, async () => {
  const series = await stockLightSeries();
  assert.equal(series.name, "Stock Light");
  assert.equal(series.id, 276);
  const { events } = await stockLightSchedule();
  assert.ok(events.length >= 1);

  const parts = await fetch("https://insights.griiip.com/meta/sessions/19833/participants", UA).then((r) => r.json());
  const car = parts.find((p) => String(p.carNumber) === "7");
  assert.ok(car, "carro 7 na endurance de Brasília");
  assert.match(car.displayName, /Koenigkan|KOENIGKAN|Di Mauro/i);

  const extended = await fetch("https://insights.griiip.com/meta/sessions/19833/extended", UA).then((r) => r.json());
  assert.equal(extended.sectorsCount, 3);
  assert.match(JSON.stringify(extended.series || extended), /Stock Light/);

  const chart = await fetch(`https://insights.griiip.com/charts/laptime-progression/19833/sectors?participants=${car.id}&startlap=1&startsector=1&endlap=20&endsector=3`, UA).then((r) => r.json());
  const points = chart.data.points[car.id] || chart.data.points[String(car.id)];
  assert.ok(points.length >= 5);
  assert.ok(points.some((p) => p.value === 121347));
  assert.ok(points.every((p) => p.sectorNumber === -1));
});

test("bootstrap ao vivo da Griiip traz trecho, carro e volta", { timeout: 30000 }, async () => {
  const live = await fetch("https://insights.griiip.com/meta/sessions-schedule-live", UA).then((r) => r.json());
  assert.ok(Array.isArray(live) && live.length > 0);
  const sid = live.find((s) => s.leaderLap > 0)?.sid || live[0].sid;
  const boot = await fetch(`https://insights.griiip.com/api/v2/public/live/session/${sid}/bootstrap`, UA).then((r) => r.json());
  const sector = (boot.sectors || []).find((s) => s.sectorTimeMillis > 0 && s.sectorNumber >= 1 && s.sectorNumber <= 3);
  assert.ok(sector, `sessão ${sid} sem trecho na janela`);
  assert.equal(typeof sector.lapNumber, "number");
  assert.ok(String(sector.carNumber).length > 0);
  assert.ok((boot.participants || []).some((p) => String(p.carNumber).length > 0 && (p.displayName || p.threeLettersName)));
  assert.ok(Array.isArray(boot.laps));
});

test("Audace: o arquivo 2026 da Stock Light lista CSV de volta a volta", { timeout: 40000 }, async () => {
  const catalog = await audaceCatalog({ force: true });
  const flat = catalog.events.flatMap((ev) => ev.sessions.map((s) => s.id));
  assert.ok(flat.some((id) => id.includes("SL26_6_T2_LAPS_CSV.csv")));
  assert.ok(catalog.upcoming);
  assert.match(catalog.upcoming.circuito, /Interlagos/);
});

test("demonstração local devolve as saídas do carro 7", async () => {
  const detail = await sessionDetail("demo:brasilia-t2");
  assert.ok(detail.cars.some((c) => c.number === "7"));
  const laps = await sessionLaps("demo:brasilia-t2", "7", {});
  assert.equal(laps.stints[0].laps[0].lap, 2);
  assert.equal(laps.stints[0].laps.length, 6);
  const drip = await sessionLaps("demo:brasilia-t2", "7", { drip: true, reset: true });
  assert.equal(drip.revealed, 1);
  assert.equal(drip.total, 11);
  assert.equal(drip.stints.length, 0);
});
