const TEMP_KEYS = ["tDD", "tDE", "tTD", "tTE"];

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
  for (const s of S.ss) {
    if (!s.set || typeof s.set !== "object") s.set = {};
    if (!s.final || typeof s.final !== "object") s.final = {};
    for (const k of TEMP_KEYS) {
      if (s.set[k] != null && s.set[k] !== "" && (s.final[k] == null || s.final[k] === "")) {
        s.final[k] = s.set[k];
      }
      delete s.set[k];
    }
    if (!Array.isArray(s.laps)) s.laps = [];
    if (typeof s.notes !== "string") s.notes = s.notes ? String(s.notes) : "";
    if (!s.name) s.name = "Saída";
  }
  if (S.ss.length && !S.ss.some((s) => s.id === S.cur)) S.cur = S.ss[0].id;
  return S;
}
