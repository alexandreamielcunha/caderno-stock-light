import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { blankState, carsFromState, lapsForCar, mergeWindow, packCar, rankingFromState } from "./normalize.js";

const API = "https://insights.griiip.com";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "data", "live");
const UA = "Mozilla/5.0 (compatible; CadernoStockLight/1.0)";

async function getJson(path) {
  const res = await fetch(API + path, {
    headers: { accept: "application/json", "user-agent": UA },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`${path} respondeu ${res.status}`);
  return res.json();
}

let seriesPromise = null;

/** A página live.audacetech.com.br/series/275 abre a Stock Car Pro. A Stock Light é a série 276. */
export function stockLightSeries() {
  if (!seriesPromise) {
    seriesPromise = (async () => {
      const list = await getJson("/meta/series/selector-view?dataDomain=RealWorld");
      const hit = (Array.isArray(list) ? list : []).find((row) => /^stock light$/i.test(row.series?.name || ""));
      if (!hit) throw new Error("Série Stock Light não encontrada na Griiip");
      return hit.series;
    })().catch((error) => {
      seriesPromise = null;
      throw error;
    });
  }
  return seriesPromise;
}

export async function stockLightSchedule() {
  const series = await stockLightSeries();
  const seasons = await getJson(`/meta/series/${series.id}/seasons`);
  const season = seasons.find((s) => s.isRunning) || seasons[seasons.length - 1];
  if (!season) return { series, season: null, events: [] };
  const events = await getJson(`/meta/season/${season.id}/schedule`);
  return { series, season, events: Array.isArray(events) ? events : [] };
}

export async function liveSessions() {
  const { series, events } = await stockLightSchedule();
  const now = Date.now();
  const windowMs = 7 * 24 * 60 * 60 * 1000;
  const sessions = [];
  for (const ev of events) {
    for (const s of ev.sessions || []) {
      const start = Date.parse(s.startTime || "");
      const recent = Number.isFinite(start) && Math.abs(now - start) <= windowMs;
      if (!s.isLive && !recent) continue;
      sessions.push({
        id: `griiip:${s.id}`,
        label: s.name || `Sessão ${s.id}`,
        detail: `${ev.eventName || ev.trackName || ""} · ${fmtWhen(s.startTime)}`.replace(/^ · /, ""),
        live: !!s.isLive,
        replay: false,
        sessionId: s.id,
      });
    }
  }
  sessions.sort((a, b) => Number(b.live) - Number(a.live) || b.sessionId - a.sessionId);
  return { seriesId: series.id, seriesName: series.name, sessions };
}

function fmtWhen(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

const watchers = new Map();

function fileOf(sessionId) {
  return join(ROOT, `${sessionId}.json`);
}

let liveStore = null;
const saved = new Map();

/** Guarda a captura ao vivo no banco: reinício ou novo deploy não perdem os trechos já vistos. */
export function setLiveStore(store) {
  liveStore = store;
}

async function readState(sessionId) {
  if (liveStore) {
    try {
      const fromDb = await liveStore.getLive(sessionId);
      if (fromDb) return { ...blankState(), ...fromDb };
    } catch (error) {
      console.error("captura ao vivo (banco):", error.message);
    }
  }
  try {
    return JSON.parse(await readFile(fileOf(sessionId), "utf8"));
  } catch {
    return blankState();
  }
}

function persistLive(sessionId, state) {
  if (!liveStore) return;
  const size = Object.keys(state.sectors || {}).length + Object.keys(state.laps || {}).length + Object.keys(state.pits || {}).length;
  const last = saved.get(sessionId);
  const now = Date.now();
  if (last && (now - last.at < 10000 || (size === last.size && now - last.at < 60000))) return;
  saved.set(sessionId, { at: now, size });
  liveStore.putLive(sessionId, state).catch((error) => console.error("captura ao vivo (banco):", error.message));
}

async function writeState(sessionId, state) {
  try {
    await mkdir(ROOT, { recursive: true });
    const path = fileOf(sessionId);
    const tmp = path + ".tmp";
    await writeFile(tmp, JSON.stringify(state));
    await rename(tmp, path);
  } catch (error) {
    if (!liveStore) throw error;
  }
  persistLive(sessionId, state);
}

async function poll(sessionId, state) {
  const [boot, pitOut] = await Promise.all([
    getJson(`/api/v2/public/live/session/${sessionId}/bootstrap`),
    getJson(`/live/pit-out/${sessionId}`).catch(() => []),
  ]);
  mergeWindow(state, boot, pitOut);
  await writeState(sessionId, state);
  return state;
}

async function ensure(sessionId) {
  let watcher = watchers.get(sessionId);
  if (!watcher) {
    const state = await readState(sessionId);
    watcher = { state, inflight: null, lastWanted: 0, timer: null };
    watcher.timer = setInterval(() => {
      if (Date.now() - watcher.lastWanted > 120000) {
        clearInterval(watcher.timer);
        watchers.delete(sessionId);
        return;
      }
      if (watcher.inflight) return;
      watcher.inflight = poll(sessionId, watcher.state).catch((error) => {
        watcher.state.error = error.message;
      }).finally(() => {
        watcher.inflight = null;
      });
    }, 3000);
    if (watcher.timer.unref) watcher.timer.unref();
    watchers.set(sessionId, watcher);
  }
  watcher.lastWanted = Date.now();
  const stale = !watcher.state.updatedAt || Date.now() - Date.parse(watcher.state.updatedAt) > 3000;
  if (stale) {
    if (!watcher.inflight) {
      watcher.inflight = poll(sessionId, watcher.state).catch((error) => {
        watcher.state.error = error.message;
        return watcher.state;
      }).finally(() => {
        watcher.inflight = null;
      });
    }
    await watcher.inflight;
  }
  return watcher.state;
}

export function sessionNumeric(id) {
  const n = String(id || "");
  return /^\d+$/.test(n) ? n : null;
}

export async function griiipDetail(sessionId) {
  const state = await ensure(sessionId);
  let cars = carsFromState(state);
  if (!cars.length) {
    try {
      const parts = await getJson(`/meta/sessions/${sessionId}/participants`);
      if (Array.isArray(parts) && parts.length) {
        state.participants = parts.map((p) => ({
          ...p,
          pid: p.pid || p.id,
          displayName: p.displayName,
          carNumber: p.carNumber,
        }));
        cars = carsFromState(state);
      }
    } catch {
      /* a lista de inscritos some junto com a sessão */
    }
  }
  const info = state.info || {};
  const live = info.isStarted === true && info.hasSeenChequered !== true;
  return { cars, live, updatedAt: state.updatedAt, error: state.error, sessionName: info.sessionName || info.seriesName || "" };
}

export async function griiipCarLaps(sessionId, carNumber) {
  const state = await ensure(sessionId);
  const { car, laps, pitLaps } = lapsForCar(state, carNumber);
  if (!car) return { missing: true, cars: carsFromState(state) };
  const packed = packCar(`griiip:${sessionId}`, car.number, car.name, laps, pitLaps, { markPartial: true });
  let chartLaps = null;
  const complete = packed.stints.reduce((n, s) => n + s.laps.length, 0);
  if (!complete && car.pid) {
    try {
      const chart = await getJson(`/charts/laptime-progression/${sessionId}/sectors?participants=${car.pid}&startlap=1&startsector=1&endlap=200&endsector=3`);
      const points = chart?.data?.points?.[car.pid] || chart?.data?.points?.[String(car.pid)] || [];
      chartLaps = points.filter((p) => p && p.value > 0).length;
    } catch {
      chartLaps = null;
    }
  }
  const info = state.info || {};
  return {
    ...packed,
    carNumber: car.number,
    live: info.isStarted === true && info.hasSeenChequered !== true,
    updatedAt: state.updatedAt,
    chartLaps,
    error: state.error,
  };
}

let raceCache = { at: 0, value: null };

/** Provas (1, 2 e 3) da etapa mais próxima de hoje, pelo calendário da Griiip. */
export async function raceSessions() {
  if (raceCache.value && Date.now() - raceCache.at < 60000) return raceCache.value;
  const { events } = await stockLightSchedule();
  const now = Date.now();
  let best = null;
  for (const ev of events) {
    const races = {};
    const practice = {};
    for (const s of ev.sessions || []) {
      const p = /^\s*(\d)\s*[ªº°]?\s*treino/i.exec(s.name || "");
      if (p) practice[Number(p[1])] = { n: Number(p[1]), sessionId: s.id, name: s.name, start: s.startTime, end: s.endTime, live: !!s.isLive };
      const m = /^\s*(\d)\s*[ªº°]?\s*corrida/i.exec(s.name || "");
      if (!m) continue;
      races[Number(m[1])] = { race: Number(m[1]), sessionId: s.id, name: s.name, start: s.startTime, live: !!s.isLive };
    }
    const starts = Object.values(races).map((r) => Date.parse(r.start)).filter(Number.isFinite);
    if (!starts.length) continue;
    const dist = Math.abs(now - Math.min(...starts));
    if (!best || dist < best.dist) best = { dist, event: ev.eventName || "", races, practice };
  }
  const value = best ? { event: best.event, races: best.races, practice: best.practice } : { event: "", races: {}, practice: {} };
  raceCache = { at: Date.now(), value };
  return value;
}

/** Posições e voltas de uma sessão da Griiip, vindas do mesmo captador do caderno. */
export async function griiipRanking(sessionId) {
  const state = await ensure(sessionId);
  const info = state.info || {};
  const ranking = rankingFromState(state);
  return {
    sessionId,
    sessionName: info.sessionName || "",
    started: info.isStarted === true,
    finished: info.hasSeenChequered === true,
    updatedAt: state.updatedAt,
    error: state.error,
    ...ranking,
  };
}
