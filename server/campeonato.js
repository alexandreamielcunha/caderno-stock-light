import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RACES, RKL, computeChampionship, mapCar, raceResults } from "../lib/campeonato.js";
import { griiipRanking, raceSessions } from "./griiip.js";
import { buildChampionshipXlsx } from "./campeonato-xlsx.js";

const HERE = dirname(fileURLToPath(import.meta.url));
export const BASE = JSON.parse(readFileSync(join(HERE, "campeonato-base.json"), "utf8"));
const DEFAULT_SETTINGS = { noScore: [], shift: false, aliases: {}, teamsBefore: {} };

export const RULES = [
  "Pontos por posição (Art. 5.22): P1 e P2 30-26-22-19-17-15-14-13-12-11-10-9-8-7-6-5-4-3-2-1; P3 24-20-18-17-16-15-14-13-12-11-10-9-8-7-6-5-4-3-2-1. Do 21º em diante, zero.",
  "Descartes (Art. 5.23): cada piloto desconta as duas piores pontuações entre as provas 1a a 15a e a P1 desta etapa. Endurance (16R, 16A) e as duas últimas provas do ano (P2 e P3) não entram nos descartes.",
  "Desempate (Art. 5.25): pontos sem descartes; depois vitórias, segundos lugares e assim por diante e a melhor posição na última prova. Só as provas desta etapa têm posição na base; antes disso vale a ordem da planilha.",
  "Regra dos 75% (Art. 5.26): quem fica abaixo de 75% das voltas do vencedor (arredondado para baixo) não pontua. Só é aplicada quando a captura de voltas está completa.",
  "Convidados, substitutos e pilotos estrangeiros não pontuam (Arts. 4.4, 4.5 e 4.6): marque o carro em “Não pontuam”.",
  "Resultado oficial: só vale o que os comissários publicam (Art. 5.27). Travar a prova grava a ordem usada aqui; dá para ajustar a ordem antes de travar (punições).",
];

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

export function createCampeonato({ store = null, ranking = griiipRanking, sessions = raceSessions } = {}) {
  const mem = { locks: {}, settings: clone(DEFAULT_SETTINGS) };

  async function loadState() {
    if (!store) return { locks: clone(mem.locks), settings: { ...clone(DEFAULT_SETTINGS), ...clone(mem.settings) }, persisted: false };
    const locks = (await store.getChamp("locks")) || {};
    const settings = { ...clone(DEFAULT_SETTINGS), ...((await store.getChamp("settings")) || {}) };
    return { locks, settings, persisted: true };
  }
  async function saveLocks(locks) {
    if (store) await store.putChamp("locks", locks);
    else mem.locks = clone(locks);
  }
  async function saveSettings(settings) {
    if (store) await store.putChamp("settings", settings);
    else mem.settings = clone(settings);
  }

  async function raceInfo(raceNo, session) {
    let known = { event: "", races: {} };
    try {
      known = await sessions();
    } catch {
      /* sem calendário: só com ?session= */
    }
    const entry = known.races[raceNo] || null;
    const sessionId = session || entry?.sessionId || null;
    return { event: known.event, entry, sessionId, races: known.races };
  }

  async function liveFor(raceNo, session, settings) {
    const info = await raceInfo(raceNo, session);
    const out = { info, ranking: null, results: null, error: "" };
    if (!info.sessionId) return out;
    try {
      out.ranking = await ranking(info.sessionId);
    } catch (error) {
      out.error = error.message || "sem resposta da cronometragem";
      return out;
    }
    if (out.ranking.cars.length && out.ranking.started !== false) {
      out.results = raceResults(BASE, out.ranking.cars, {
        race: raceNo,
        noScore: settings.noScore,
        shift: settings.shift,
        winnerLaps: out.ranking.winnerLaps,
        lapsReliable: out.ranking.lapsReliable,
        aliases: settings.aliases,
      });
    }
    return out;
  }

  function pickRace(wanted, locks) {
    const n = Number(wanted);
    if (RACES.includes(n)) return n;
    return RACES.find((r) => !locks[r]) || 3;
  }

  /** Estado completo da tela (e do export): tabela projetada, equipes, avisos. */
  async function snapshot({ race, session } = {}) {
    const { locks, settings, persisted } = await loadState();
    const raceNo = pickRace(race, locks);
    const notes = [];
    let live = null;
    let liveData = null;
    if (!locks[raceNo]) {
      liveData = await liveFor(raceNo, session, settings);
      if (liveData.error) notes.push("Sem resposta da cronometragem: " + liveData.error);
      if (liveData.results) live = { race: raceNo, results: liveData.results };
      else if (!liveData.error) notes.push(liveData.info.sessionId ? (liveData.ranking?.started === false ? "A prova ainda não largou." : "A cronometragem ainda não tem posições desta prova.") : "Sessão desta prova não encontrada no calendário da Griiip.");
    }
    for (const r of RACES) {
      if (r < raceNo && !locks[r]) notes.push(`P${r} ainda não foi travada: os pontos dela não entram na tabela.`);
    }
    const cs = computeChampionship({ base: BASE, locks, live, teamsBefore: settings.teamsBefore });
    const mapping = (live?.results || []).map((r) => ({ number: r.number, name: r.name, key: r.key, kind: r.kind, note: r.note, position: r.position, laps: r.laps, scores: r.scores, reason: r.reason }));
    const extras = mapping.filter((m) => m.kind === "extra");
    const byName = mapping.filter((m) => m.kind === "nome" || m.kind === "alias");
    const conflicts = mapping.filter((m) => m.kind === "conflito");
    if (extras.length) notes.push(`Fora da planilha (entram com 0 ponto antes da etapa): ${extras.map((m) => `#${m.number} ${m.name}`).join(", ")}.`);
    if (byName.length) notes.push(`Ligados pelo nome (número diferente): ${byName.map((m) => `#${m.number} ${m.name} → #${m.key}`).join(", ")}.`);
    if (conflicts.length) notes.push(`Número igual, nome diferente: ${conflicts.map((m) => `#${m.number} ${m.name}`).join(", ")}.`);
    if (live && liveData?.ranking && !liveData.ranking.lapsReliable) notes.push("Regra dos 75% não conferida: a captura de voltas ainda está incompleta.");
    const present = new Set((live?.results || []).map((r) => r.key));
    const absent = live ? BASE.drivers.filter((d) => !present.has(d.number)).map((d) => `#${d.number} ${d.name}`) : [];
    return {
      serverTime: Date.now(),
      persisted,
      race: raceNo,
      event: liveData?.info.event || "",
      sessions: RACES.map((r) => ({ race: r, locked: !!locks[r], lockedAt: locks[r]?.lockedAt || null, lockSource: locks[r]?.source || null, sessionId: (liveData?.info.races || {})[r]?.sessionId || null, start: (liveData?.info.races || {})[r]?.start || null })),
      live: live
        ? { race: raceNo, sessionId: liveData.info.sessionId, sessionName: liveData.ranking?.sessionName || "", started: !!liveData.ranking?.started, finished: !!liveData.ranking?.finished, updatedAt: liveData.ranking?.updatedAt || null, cars: live.results.length, winnerLaps: liveData.ranking?.winnerLaps || 0, lapsReliable: !!liveData.ranking?.lapsReliable }
        : null,
      sources: cs.sources,
      rows: cs.rows,
      teams: cs.teams,
      notes,
      absent,
      mapping,
      settings,
      rkl: RKL,
      rules: RULES,
      _live: live,
      _locks: locks,
    };
  }

  function publicView(snap) {
    const { _live, _locks, ...rest } = snap;
    rest.rows = rest.rows.map(({ prior, endurance, rounds, ...row }) => row);
    return rest;
  }

  async function lock({ race, order, session }) {
    const raceNo = Number(race);
    if (!RACES.includes(raceNo)) return { status: 400, body: { error: "Prova inválida (1, 2 ou 3)" } };
    if (!store) return { status: 503, body: { error: "Sem banco de dados: não dá para travar" } };
    const { locks, settings } = await loadState();
    if (locks[raceNo]) return { status: 409, body: { error: `P${raceNo} já está travada` } };
    const liveData = await liveFor(raceNo, session, settings);
    let cars;
    if (Array.isArray(order) && order.length) {
      if (order.length > 60) return { status: 400, body: { error: "Ordem grande demais" } };
      const seen = liveData.ranking?.cars || [];
      const dup = order.map(String).filter((n, i, a) => a.indexOf(n) !== i);
      if (dup.length) return { status: 400, body: { error: "Número repetido na ordem: " + dup.join(", ") } };
      cars = order.map(String).map((n, i) => {
        const hit = seen.find((c) => String(c.number) === n);
        return { number: n, name: hit?.name || "", position: i + 1, laps: hit ? hit.laps : null };
      });
    } else if (liveData.ranking?.cars?.length && liveData.ranking.started !== false) {
      cars = liveData.ranking.cars;
    } else {
      return { status: 400, body: { error: "Sem posições da cronometragem; informe a ordem" } };
    }
    const results = raceResults(BASE, cars, { race: raceNo, noScore: settings.noScore, shift: settings.shift, winnerLaps: liveData.ranking?.winnerLaps, lapsReliable: !!liveData.ranking?.lapsReliable, aliases: settings.aliases });
    locks[raceNo] = { lockedAt: new Date().toISOString(), sessionId: liveData.info.sessionId, source: Array.isArray(order) && order.length ? "ordem manual" : "ao vivo", results };
    await saveLocks(locks);
    return { status: 200, body: { ok: true, race: raceNo, lockedAt: locks[raceNo].lockedAt, results: results.length } };
  }

  async function unlock({ race }) {
    const raceNo = Number(race);
    if (!RACES.includes(raceNo)) return { status: 400, body: { error: "Prova inválida (1, 2 ou 3)" } };
    if (!store) return { status: 503, body: { error: "Sem banco de dados" } };
    const { locks } = await loadState();
    if (!locks[raceNo]) return { status: 404, body: { error: `P${raceNo} não está travada` } };
    delete locks[raceNo];
    await saveLocks(locks);
    return { status: 200, body: { ok: true, race: raceNo } };
  }

  async function updateSettings(body) {
    if (!store) return { status: 503, body: { error: "Sem banco de dados" } };
    const { settings } = await loadState();
    const num = /^[\w.-]{1,8}$/;
    if (body.noScore !== undefined) {
      if (!Array.isArray(body.noScore) || body.noScore.length > 40 || !body.noScore.every((n) => num.test(String(n)))) return { status: 400, body: { error: "noScore inválido" } };
      settings.noScore = body.noScore.map(String);
    }
    if (body.shift !== undefined) settings.shift = !!body.shift;
    if (body.aliases !== undefined) {
      const entries = Object.entries(body.aliases || {});
      if (entries.length > 40 || !entries.every(([k, v]) => num.test(k) && num.test(String(v)))) return { status: 400, body: { error: "aliases inválido" } };
      settings.aliases = Object.fromEntries(entries.map(([k, v]) => [k, String(v)]));
    }
    if (body.teamsBefore !== undefined) {
      const names = new Set(BASE.teams.map((t) => t.name));
      const entries = Object.entries(body.teamsBefore || {});
      if (!entries.every(([k, v]) => names.has(k) && Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) < 10000)) return { status: 400, body: { error: "teamsBefore inválido" } };
      settings.teamsBefore = Object.fromEntries(entries.map(([k, v]) => [k, Number(v)]));
    }
    await saveSettings(settings);
    return { status: 200, body: { ok: true, settings } };
  }

  async function xlsx(opts) {
    const snap = await snapshot(opts);
    return buildChampionshipXlsx({ ...snap, live: snap._live, locks: snap._locks });
  }

  return { snapshot, publicView, lock, unlock, updateSettings, xlsx, mapCar: (car, aliases) => mapCar(BASE, car, aliases) };
}
