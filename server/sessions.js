import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { audaceCatalog, loadAudaceCsv, safeCsvPath } from "./audace.js";
import { parseAudace } from "./csv.js";
import { griiipCarLaps, griiipDetail, liveSessions, sessionNumeric } from "./griiip.js";
import { packCar } from "./normalize.js";

const DEMO_ID = "demo:brasilia-t2";
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "brasilia-t2-laps.csv");
const replayClocks = new Map();

let demoParsed = null;
async function demoCars() {
  if (!demoParsed) demoParsed = parseAudace(await readFile(FIXTURE, "utf8"));
  return demoParsed;
}

function sortCars(cars) {
  return [...cars].sort((a, b) => (Number(a.number) || 9999) - (Number(b.number) || 9999) || String(a.number).localeCompare(String(b.number)));
}

export async function catalog() {
  const [live, archive] = await Promise.all([
    liveSessions().catch((error) => ({ error: error.message, sessions: [], seriesId: null, seriesName: "Stock Light" })),
    audaceCatalog().catch((error) => ({ error: error.message, events: [], upcoming: null })),
  ]);
  return {
    fetchedAt: new Date().toISOString(),
    series: { id: live.seriesId ?? null, name: live.seriesName || "Stock Light" },
    liveError: live.error || null,
    archiveError: archive.error || null,
    upcoming: archive.upcoming || null,
    live: live.sessions || [],
    demo: {
      id: DEMO_ID,
      label: "Demonstração · Brasília 2026, Treino Livre 2",
      detail: "CSV oficial gravado, com os 3 trechos",
      live: false,
      replay: true,
    },
    archive: archive.events || [],
  };
}

export async function sessionDetail(id) {
  if (id === DEMO_ID) {
    const { cars } = await demoCars();
    return {
      id,
      replay: true,
      live: false,
      cars: sortCars(cars.map((c) => ({ number: c.number, name: c.name, klass: c.klass }))),
    };
  }
  if (id.startsWith("audace:")) {
    const path = safeCsvPath(id.slice("audace:".length));
    if (!path) return { error: "Sessão inválida", cars: [] };
    const { cars } = parseAudace(await loadAudaceCsv(path));
    return {
      id,
      replay: false,
      live: false,
      cars: sortCars(cars.map((c) => ({ number: c.number, name: c.name, klass: c.klass }))),
    };
  }
  if (id.startsWith("griiip:")) {
    const sid = sessionNumeric(id.slice("griiip:".length));
    if (!sid) return { error: "Sessão inválida", cars: [] };
    const detail = await griiipDetail(sid);
    return { id, replay: false, live: detail.live, cars: detail.cars, updatedAt: detail.updatedAt, error: detail.error };
  }
  return { error: "Sessão desconhecida", cars: [] };
}

function warningFor(packed, { live, chartLaps }) {
  const complete = packed.stints.reduce((n, s) => n + s.laps.length, 0);
  if (complete || packed.partial) return null;
  if (chartLaps) {
    return `A Griiip tem ${chartLaps} voltas deste carro, sem os 3 trechos. Os trechos chegam com a sessão ao vivo; o CSV oficial traz a volta completa depois.`;
  }
  if (live) return "A sessão está aberta e este carro ainda não fechou uma volta com 3 trechos.";
  return "Nenhuma volta com 3 trechos nesta fonte.";
}

export async function sessionLaps(id, car, { drip = false, reset = false } = {}) {
  if (!car) return { error: "Escolha o carro", stints: [] };
  if (id === DEMO_ID || id.startsWith("audace:")) {
    let parsed;
    if (id === DEMO_ID) parsed = await demoCars();
    else {
      const path = safeCsvPath(id.slice("audace:".length));
      if (!path) return { error: "Sessão inválida", stints: [] };
      parsed = parseAudace(await loadAudaceCsv(path));
    }
    const found = parsed.cars.find((c) => String(c.number) === String(car));
    if (!found) return { error: "Carro não está nesta sessão", stints: [], cars: parsed.cars.map((c) => c.number) };
    let laps = found.laps;
    let revealed = laps.length;
    if (drip) {
      const key = `${id}:${found.number}`;
      if (reset || !replayClocks.has(key)) replayClocks.set(key, Date.now());
      const start = replayClocks.get(key);
      revealed = Math.min(laps.length, 1 + Math.floor((Date.now() - start) / 4000));
      laps = laps.slice(0, revealed);
    }
    const packed = packCar(id, found.number, found.name, laps, []);
    return {
      sessionId: id,
      car: found.number,
      carName: found.name,
      live: false,
      drip: !!drip,
      revealed,
      total: found.laps.length,
      ...packed,
      warning: warningFor(packed, { live: false, chartLaps: 0 }) ,
    };
  }
  if (id.startsWith("griiip:")) {
    const sid = sessionNumeric(id.slice("griiip:".length));
    if (!sid) return { error: "Sessão inválida", stints: [] };
    const packed = await griiipCarLaps(sid, car);
    if (packed.missing) return { error: "Carro não está nesta sessão", stints: [], cars: packed.cars.map((c) => c.number) };
    const view = {
      sessionId: id,
      car: packed.carNumber,
      carName: packed.carName,
      live: packed.live,
      drip: false,
      revealed: packed.stints.reduce((n, s) => n + s.laps.length, 0),
      total: null,
      stints: packed.stints,
      excluded: packed.excluded,
      partial: packed.partial,
      updatedAt: packed.updatedAt,
      chartLaps: packed.chartLaps,
      warning: packed.error ? `Falha ao atualizar a cronometragem: ${packed.error}` : warningFor(packed, packed),
    };
    return view;
  }
  return { error: "Sessão desconhecida", stints: [] };
}
