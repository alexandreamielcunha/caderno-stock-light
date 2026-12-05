import { splitStints } from "../lib/runs.js";

export function asList(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === "object") {
    const out = [];
    for (const v of Object.values(value)) {
      if (Array.isArray(v)) out.push(...v.filter(Boolean));
      else if (v && typeof v === "object") out.push(v);
    }
    return out;
  }
  return [];
}

export function sameCar(a, b) {
  const na = String(a ?? "").trim();
  const nb = String(b ?? "").trim();
  if (na === nb) return true;
  const norm = (v) => (/^\d+$/.test(v) ? String(Number(v)) : v);
  return norm(na) === norm(nb);
}

export function blankState() {
  return { participants: [], sectors: {}, laps: {}, pits: {}, info: null, updatedAt: null, error: null };
}

/** Junta uma janela do bootstrap na memória da sessão, sem apagar trecho já visto. */
export function mergeWindow(state, boot, extraPits = []) {
  const next = state || blankState();
  next.sectors = next.sectors || {};
  next.laps = next.laps || {};
  next.pits = next.pits || {};
  const parts = asList(boot?.participants);
  if (parts.length) next.participants = parts;
  if (boot?.sessionInfo && (boot.sessionInfo.sessionName || boot.sessionInfo.seriesId || boot.sessionInfo.isStarted != null)) {
    next.info = boot.sessionInfo;
  }
  for (const s of [...asList(boot?.sectors), ...asList(boot?.currentLapSectors)]) {
    if (s.sectorNumber == null || s.lapNumber == null) continue;
    const key = `${s.pid}:${s.lapNumber}:${s.sectorNumber}`;
    next.sectors[key] = s;
  }
  for (const lap of asList(boot?.laps)) {
    if (lap.lapNumber == null) continue;
    next.laps[`${lap.pid}:${lap.lapNumber}`] = lap;
  }
  for (const pit of [...asList(boot?.pitIns), ...asList(extraPits)]) {
    if (pit.lapNumber == null) continue;
    const kind = pit.durationMillis != null && pit.lapNumber != null ? "out" : "in";
    next.pits[`${pit.pid}:${pit.lapNumber}:${kind}:${pit.ts || ""}`] = { ...pit, kind };
  }
  next.updatedAt = new Date().toISOString();
  next.error = null;
  return next;
}

function carName(p) {
  if (!p) return "";
  return p.displayName || [p.firstname, p.lastname].filter(Boolean).join(" ") || p.threeLettersName || "";
}

export function carsFromState(state) {
  const byNumber = new Map();
  for (const p of state.participants || []) {
    if (p.carNumber == null || p.carNumber === "") continue;
    byNumber.set(String(p.carNumber), { number: String(p.carNumber), name: carName(p), pid: p.pid });
  }
  for (const s of Object.values(state.sectors || {})) {
    const number = String(s.carNumber ?? "");
    if (!number || byNumber.has(number)) continue;
    byNumber.set(number, { number, name: "", pid: s.pid });
  }
  return [...byNumber.values()].sort((a, b) => (Number(a.number) || 9999) - (Number(b.number) || 9999) || a.number.localeCompare(b.number));
}

export function lapsForCar(state, carNumber) {
  const cars = carsFromState(state);
  const car = cars.find((c) => sameCar(c.number, carNumber));
  if (!car) return { car: null, laps: [], pitLaps: [] };
  const byLap = new Map();
  for (const s of Object.values(state.sectors || {})) {
    if (!sameCar(s.carNumber, car.number)) continue;
    const sector = Number(s.sectorNumber);
    if (sector < 1 || sector > 3) continue;
    const lapNo = Number(s.lapNumber);
    const lap = byLap.get(lapNo) || { lap: lapNo, t: [null, null, null], lapTime: null };
    if (s.sectorTimeMillis > 0) lap.t[sector - 1] = s.sectorTimeMillis;
    byLap.set(lapNo, lap);
  }
  for (const lap of Object.values(state.laps || {})) {
    if (!sameCar(lap.carNumber, car.number)) continue;
    const lapNo = Number(lap.lapNumber);
    const row = byLap.get(lapNo) || { lap: lapNo, t: [null, null, null], lapTime: null };
    if (lap.lapTimeMillis > 0) row.lapTime = lap.lapTimeMillis;
    byLap.set(lapNo, row);
  }
  const pitLaps = [];
  for (const pit of Object.values(state.pits || {})) {
    if (!sameCar(pit.carNumber, car.number)) continue;
    if (Number(pit.lapNumber) >= 1) pitLaps.push(Number(pit.lapNumber));
  }
  return { car, laps: [...byLap.values()], pitLaps };
}

export function packCar(sessionId, carNumber, carName, laps, pitLaps, { markPartial = false } = {}) {
  const split = splitStints(laps, { pitLaps });
  const stints = split.stints.map((stint) => ({
    key: `${sessionId}:${carNumber}:from:${stint.from}`,
    from: stint.from,
    to: stint.to,
    laps: stint.laps.map((lap) => ({
      key: `${sessionId}:${carNumber}:${lap.lap}`,
      lap: lap.lap,
      t: lap.t,
    })),
  }));
  let excluded = split.excluded;
  let partial = null;
  if (markPartial && laps.length) {
    const last = [...laps].sort((a, b) => a.lap - b.lap).at(-1);
    const have = (last.t || []).filter((x) => x > 0).length;
    const open = excluded.find((e) => e.lap === last.lap && e.reasons.length === 1 && e.reasons[0] === "trecho");
    if (open && have > 0 && have < 3) {
      partial = { lap: last.lap, have };
      excluded = excluded.filter((e) => e !== open);
    }
  }
  return { stints, excluded, partial, median: split.median, carName: carName || "" };
}
