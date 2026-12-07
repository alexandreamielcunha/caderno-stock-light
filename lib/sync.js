import { expandAltura } from "./migrate.js";
import { orderLaps } from "./place.js";

export const META_ID = "meta";
const SEED_GRACE_MS = 5 * 60 * 1000;

/** JSON com chaves ordenadas: o jsonb do Postgres reordena chaves, o hash não pode mudar com isso. */
export function canon(v) {
  if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]";
  if (v && typeof v === "object") {
    return "{" + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ":" + canon(v[k])).join(",") + "}";
  }
  return JSON.stringify(v === undefined ? null : v);
}

export function runHash(run) {
  const { updatedAt, ...rest } = run;
  return canon(rest);
}

/** Último a escrever vence (updatedAt); empate: a exclusão vence. */
export function wins(a, b) {
  if (!b) return true;
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt;
  return !!a.deleted && !b.deleted;
}

const empty = (v) => v == null || v === "";

/** Saída sem nenhuma informação (nada digitado, sem voltas). Voltas "0" com Set vazio também é vazio. */
export function isBlankRun(run) {
  if ((run.laps || []).length || run.autoKey || !empty(run.notes)) return false;
  if (Object.values(run.final || {}).some((v) => !empty(v))) return false;
  for (const [k, v] of Object.entries(run.set || {})) {
    if (empty(v)) continue;
    if (k === "nVoltas" && String(v) === "0") continue;
    return false;
  }
  return true;
}

const sortedHidden = (S) => canon([...(S.hiddenKeys || [])].sort());

/** Forma antiga da altura (um valor na dianteira e um na traseira), para não carimbar só por causa da migração. */
function legacyAlturaRun(run) {
  const set = { ...(run.set || {}) };
  let changed = false;
  if ("aDD" in set || "aDE" in set) {
    if ((set.aDD || "") === (set.aDE || "")) {
      const v = set.aDD || set.aDE || "";
      if (v !== "") set.aD = v;
      delete set.aDD;
      delete set.aDE;
      changed = true;
    }
  }
  if ("aTD" in set || "aTE" in set) {
    if ((set.aTD || "") === (set.aTE || "")) {
      const v = set.aTD || set.aTE || "";
      if (v !== "") set.aT = v;
      delete set.aTD;
      delete set.aTE;
      changed = true;
    }
  }
  return changed ? { ...run, set } : run;
}

/** Carimba updatedAt nas saídas que mudaram, registra exclusões (tombstones) e a meta do caderno. */
export function stamp(S, track, now) {
  let changed = false;
  if (!S.tomb || typeof S.tomb !== "object") S.tomb = {};
  const ids = new Set();
  for (const run of S.ss) {
    const id = String(run.id);
    ids.add(id);
    const h = runHash(run);
    const known = track.hashes[id];
    if (known !== h) {
      const migratedOnly = known !== undefined && runHash(legacyAlturaRun(run)) === known;
      if (!migratedOnly && (known !== undefined || !Number.isFinite(run.updatedAt))) {
        run.updatedAt = now;
        changed = true;
      }
      track.hashes[id] = h;
    }
    if (S.tomb[id] !== undefined && S.tomb[id] < run.updatedAt) delete S.tomb[id];
  }
  for (const id of Object.keys(track.hashes)) {
    if (ids.has(id)) continue;
    delete track.hashes[id];
    S.tomb[id] = now;
    changed = true;
  }
  const hm = sortedHidden(S);
  if (track.metaHash !== hm) {
    if (track.metaHash !== undefined) {
      S.metaAt = now;
      changed = true;
    } else if (!Number.isFinite(S.metaAt)) {
      S.metaAt = S.hiddenKeys.length ? now : 0;
    }
    track.metaHash = hm;
  }
  return changed;
}

/** Registros a enviar: o que mudou desde o último envio confirmado. */
export function outbox(S, pushed) {
  const out = [];
  for (const run of S.ss) {
    const id = String(run.id);
    if (pushed[id] === run.updatedAt) continue;
    if (pushed[id] === undefined && isBlankRun(run)) continue;
    out.push({ id, kind: "run", updatedAt: run.updatedAt, deleted: false, data: JSON.parse(JSON.stringify(run)) });
  }
  for (const [id, at] of Object.entries(S.tomb || {})) {
    if (pushed[id] === at) continue;
    out.push({ id, kind: "run", updatedAt: at, deleted: true, data: null });
  }
  if (S.metaAt > 0 && pushed[META_ID] !== S.metaAt) {
    out.push({ id: META_ID, kind: "meta", updatedAt: S.metaAt, deleted: false, data: { hiddenKeys: [...S.hiddenKeys] } });
  }
  return out;
}

export function markPushed(track, sent) {
  for (const r of sent) track.pushed[r.id] = r.updatedAt;
}

/** Saídas com o mesmo autoKey (mesma volta importada em dois aparelhos) viram uma só. */
export function dedupeAuto(S, track, now) {
  const groups = new Map();
  for (const run of S.ss) {
    if (!run.autoKey) continue;
    const g = groups.get(run.autoKey) || [];
    g.push(run);
    groups.set(run.autoKey, g);
  }
  let changed = false;
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    g.sort((a, b) => Number(a.id) - Number(b.id));
    const keep = g[0];
    const have = new Set((keep.laps || []).map((l) => l.key).filter(Boolean));
    for (const dup of g.slice(1)) {
      for (const lap of dup.laps || []) {
        if (lap.key && !have.has(lap.key)) {
          keep.laps.push(lap);
          have.add(lap.key);
        } else if (!lap.key) keep.laps.push(lap);
      }
      S.ss.splice(S.ss.indexOf(dup), 1);
      const id = String(dup.id);
      delete track.hashes[id];
      S.tomb[id] = now;
    }
    keep.laps = orderLaps(keep.laps);
    changed = true;
  }
  return changed;
}

/** Saída vazia criada sozinha (ou antiga, sem uso) some quando chegam dados reais de outro aparelho. */
export function dropSeeds(S, track, pushed, now) {
  if (!S.ss.some((r) => !isBlankRun(r))) return false;
  let changed = false;
  for (const run of [...S.ss]) {
    const id = String(run.id);
    if (!isBlankRun(run) || pushed[id] !== undefined) continue;
    const old = Number.isFinite(run.updatedAt) && now - run.updatedAt > SEED_GRACE_MS && /^Saída \d+$/.test(run.name || "");
    if (!run.seed && !old) continue;
    S.ss.splice(S.ss.indexOf(run), 1);
    delete track.hashes[id];
    changed = true;
  }
  return changed;
}

/** Junta os registros do servidor no caderno local. Devolve true se algo mudou. */
export function applyRemote(S, track, records, now) {
  if (!S.tomb || typeof S.tomb !== "object") S.tomb = {};
  let changed = false;
  for (const r of records || []) {
    if (r.kind === "meta") {
      const local = { updatedAt: Number.isFinite(S.metaAt) ? S.metaAt : 0 };
      if (!wins(r, local) || r.updatedAt === local.updatedAt) continue;
      S.hiddenKeys = Array.isArray(r.data?.hiddenKeys) ? [...r.data.hiddenKeys] : [];
      S.metaAt = r.updatedAt;
      track.metaHash = sortedHidden(S);
      track.pushed[META_ID] = r.updatedAt;
      changed = true;
      continue;
    }
    const id = String(r.id);
    const run = S.ss.find((x) => String(x.id) === id);
    const local = S.tomb[id] !== undefined && (!run || S.tomb[id] >= run.updatedAt)
      ? { updatedAt: S.tomb[id], deleted: true }
      : run ? { updatedAt: run.updatedAt, deleted: false } : null;
    if (local && local.updatedAt === r.updatedAt && local.deleted === !!r.deleted) {
      track.pushed[id] = r.updatedAt;
      continue;
    }
    if (!wins(r, local)) continue;
    if (r.deleted) {
      if (run) S.ss.splice(S.ss.indexOf(run), 1);
      delete track.hashes[id];
      S.tomb[id] = r.updatedAt;
    } else {
      const next = JSON.parse(JSON.stringify(r.data || {}));
      next.id = run ? run.id : (Number.isFinite(Number(next.id)) ? Number(next.id) : r.id);
      next.updatedAt = r.updatedAt;
      if (!next.set || typeof next.set !== "object") next.set = {};
      expandAltura(next.set);
      if (run) S.ss[S.ss.indexOf(run)] = next;
      else S.ss.push(next);
      track.hashes[id] = runHash(next);
      delete S.tomb[id];
    }
    track.pushed[id] = r.updatedAt;
    changed = true;
  }
  if (dedupeAuto(S, track, now)) changed = true;
  if (dropSeeds(S, track, track.pushed, now)) changed = true;
  S.ss.sort((a, b) => Number(a.id) - Number(b.id));
  if (changed && S.ss.length && !S.ss.some((s) => s.id === S.cur)) S.cur = S.ss[S.ss.length - 1].id;
  return changed;
}

/** Valida um registro vindo do cliente. Devolve null se for inválido. */
export function cleanRecord(r, now = Date.now()) {
  if (!r || typeof r !== "object") return null;
  const id = String(r.id ?? "");
  if (!/^[\w:.-]{1,64}$/.test(id)) return null;
  const kind = r.kind === "meta" ? "meta" : r.kind === "run" ? "run" : null;
  if (!kind || (kind === "meta") !== (id === META_ID)) return null;
  let updatedAt = Number(r.updatedAt);
  if (!Number.isFinite(updatedAt) || updatedAt < 0) return null;
  updatedAt = Math.floor(Math.min(updatedAt, now + 10 * 60 * 1000));
  const deleted = !!r.deleted;
  if (deleted) return { id, kind, updatedAt, deleted: true, data: null };
  if (!r.data || typeof r.data !== "object" || Array.isArray(r.data)) return null;
  if (kind === "run" && !Array.isArray(r.data.laps)) return null;
  return { id, kind, updatedAt, deleted: false, data: r.data };
}
