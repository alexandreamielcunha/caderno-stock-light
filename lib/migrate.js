import { idTime, newId } from "./ids.js";

const TEMP_KEYS = ["tDD", "tDE", "tTD", "tTE"];
/** Altura e convergência antigas (dianteira/traseira) viram os quatro cantos. */
export const AXIS_PAIRS = [
  ["aD", ["aDD", "aDE"]],
  ["aT", ["aTD", "aTE"]],
  ["vD", ["vDD", "vDE"]],
  ["vT", ["vTD", "vTE"]],
];

/** Copia valor dianteiro/traseiro antigo para os dois cantos, sem sobrescrever o que já existir. */
export function expandAxisPairs(set) {
  if (!set || typeof set !== "object") return set;
  for (const [old, corners] of AXIS_PAIRS) {
    if (set[old] != null && set[old] !== "") {
      for (const k of corners) {
        if (set[k] == null || set[k] === "") set[k] = set[old];
      }
    }
    delete set[old];
  }
  return set;
}

export const expandAltura = expandAxisPairs;

function parseSetLaps(value) {
  if (value == null || value === "") return 0;
  const n = Number(String(value).trim().replace(",", "."));
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

/** Copia o setup da saída anterior e, se o Set for o mesmo, soma as voltas já feitas nesse jogo. */
export function nextRunSet(prev) {
  if (!prev || typeof prev !== "object") return {};
  const set = prev.set && typeof prev.set === "object" ? { ...prev.set } : {};
  const prevName = String((prev.set && prev.set.jogo) || "");
  if (String(set.jogo || "") === prevName) {
    const laps = Array.isArray(prev.laps) ? prev.laps.length : 0;
    set.nVoltas = String(parseSetLaps(prev.set && prev.set.nVoltas) + laps);
  }
  return set;
}

/** Completa cadernos antigos (só `set`) com setup final vazio, sem perder volta nem acerto. */
export function migrate(raw) {
  const S = raw && typeof raw === "object" ? raw : {};
  if (!Array.isArray(S.ss)) S.ss = [];
  if (!Array.isArray(S.hiddenKeys)) S.hiddenKeys = [];
  if (!S.follow || typeof S.follow !== "object") {
    S.follow = { sessionId: "", car: "", auto: false, replay: false };
  } else {
    S.follow.sessionId = S.follow.sessionId || "";
    S.follow.car = S.follow.car || "";
    S.follow.auto = !!S.follow.auto;
    S.follow.replay = !!S.follow.replay;
  }
  if (!S.tomb || typeof S.tomb !== "object" || Array.isArray(S.tomb)) S.tomb = {};
  for (const k of Object.keys(S.tomb)) if (!Number.isFinite(S.tomb[k])) delete S.tomb[k];
  if (!Number.isFinite(S.metaAt)) S.metaAt = null;
  const usedIds = new Set();
  for (const s of S.ss) {
    // Id estável e updatedAt para a sincronização entre aparelhos.
    if (s.id == null || s.id === "" || usedIds.has(String(s.id))) s.id = newId();
    usedIds.add(String(s.id));
    if (!Number.isFinite(s.updatedAt)) s.updatedAt = idTime(s.id) ?? Date.now();
    if (!s.set || typeof s.set !== "object") s.set = {};
    if (!s.final || typeof s.final !== "object") s.final = {};
    expandAxisPairs(s.set);
    for (const k of TEMP_KEYS) {
      if (s.set[k] != null && s.set[k] !== "" && (s.final[k] == null || s.final[k] === "")) {
        s.final[k] = s.set[k];
      }
      delete s.set[k];
    }
    if (s.set.jogo == null) s.set.jogo = "";
    else s.set.jogo = String(s.set.jogo);
    if (s.set.nVoltas == null) s.set.nVoltas = "";
    else s.set.nVoltas = String(s.set.nVoltas);
    if (!Array.isArray(s.laps)) s.laps = [];
    if (typeof s.notes !== "string") s.notes = s.notes ? String(s.notes) : "";
    if (!s.name) s.name = "Saída";
  }
  if (S.ss.length && !S.ss.some((s) => s.id === S.cur)) S.cur = S.ss[0].id;
  return S;
}
