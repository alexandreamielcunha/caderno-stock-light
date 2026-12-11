import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RACES, RKL, computeChampionship, mapCar, raceResults } from "../lib/campeonato.js";
import { griiipRanking, raceSessions } from "./griiip.js";
import { buildChampionshipXlsx } from "./campeonato-xlsx.js";

const HERE = dirname(fileURLToPath(import.meta.url));
export const BASE = JSON.parse(readFileSync(join(HERE, "campeonato-base.json"), "utf8"));
const DEFAULT_SETTINGS = { noScore: [], shift: false, aliases: {} };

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

/** Modo TESTE: um treino da etapa pontuado como se fosse a P1. Desliga sozinho antes da P1 de verdade. */
export const TEST_GUARD_MIN = 30; // minutos antes da largada da P1 em que o teste desliga sozinho
export const TEST_HARD_END = Date.parse("2026-12-12T13:30:00-03:00"); // trava de segurança, mesmo sem calendário

export function createCampeonato({ store = null, ranking = griiipRanking, sessions = raceSessions, now = () => Date.now(), env = process.env } = {}) {
  const mem = { locks: {}, settings: clone(DEFAULT_SETTINGS), test: null, testLocks: {} };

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
  const loadTest = async () => (store ? (await store.getChamp("test")) || null : clone(mem.test));
  const saveTest = async (v) => { if (store) await store.putChamp("test", v); else mem.test = clone(v); };
  const loadTestLocks = async () => (store ? (await store.getChamp("testlocks")) || {} : clone(mem.testLocks));
  const saveTestLocks = async (v) => { if (store) await store.putChamp("testlocks", v); else mem.testLocks = clone(v); };

  /**
   * Estado do modo teste. Liga por padrão (sem registro no banco) e desliga: por registro `{on:false}`,
   * pela variável CAMPEONATO_TESTE=off, 30 min antes da P1 real, ou na trava de segurança (12/12 13:30 BRT).
   */
  async function testStatus(known) {
    const stored = await loadTest();
    const p1 = known?.races?.[1]?.start ? Date.parse(known.races[1].start) : NaN;
    const endsAt = Math.min(TEST_HARD_END, Number.isFinite(p1) ? p1 - TEST_GUARD_MIN * 60000 : Infinity);
    let on = true;
    let why = "";
    if (String(env.CAMPEONATO_TESTE || "").toLowerCase() === "off") { on = false; why = "variável CAMPEONATO_TESTE=off"; }
    else if (stored && stored.on === false) { on = false; why = "desligado pela equipe"; }
    else if (now() >= endsAt) { on = false; why = "prazo do teste encerrado (antes da P1 real)"; }
    else if (!(stored?.sessionId || known?.practice?.[2] || Object.keys(known?.practice || {}).length)) { on = false; why = "sem treino no calendário"; }
    const options = Object.values(known?.practice || {}).sort((a, b) => Date.parse(a.start) - Date.parse(b.start)).map((s) => ({ sessionId: s.sessionId, name: s.name, start: s.start }));
    // padrão: o "2º Treino" (TL2) da etapa
    const auto = known?.practice?.[2] || options[0] || null;
    const chosenId = stored?.sessionId ? Number(stored.sessionId) : auto?.sessionId || null;
    const chosen = options.find((o) => o.sessionId === chosenId) || (chosenId ? { sessionId: chosenId, name: "", start: null } : null);
    return { on, why, sessionId: chosenId, sessionName: chosen?.name || "", start: chosen?.start || null, endsAt: Number.isFinite(endsAt) ? endsAt : null, options, explicit: !!stored };
  }

  async function knownSessions() {
    try {
      return await sessions();
    } catch {
      return { event: "", races: {}, practice: {} }; /* sem calendário: só com ?session= */
    }
  }

  async function raceInfo(raceNo, session, test, known) {
    const entry = known.races[raceNo] || null;
    const useTest = !!(test?.on && raceNo === 1 && !session);
    const sessionId = session || (useTest ? test.sessionId : null) || entry?.sessionId || null;
    return { event: known.event, entry, sessionId, races: known.races, test: useTest };
  }

  async function liveFor(raceNo, session, settings, test, known) {
    const info = await raceInfo(raceNo, session, test, known || (await knownSessions()));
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
        lapsReliable: info.test ? false : out.ranking.lapsReliable, // treino não tem regra dos 75%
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

  /** Estado completo da tela (e do export): tabela projetada, avisos. */
  async function snapshot({ race, session } = {}) {
    const state = await loadState();
    const { settings, persisted } = state;
    const known = await knownSessions();
    const test = await testStatus(known);
    // No teste a P1 é só do teste: a trava real da P1 fica de fora e só vale a trava de teste.
    let locks = state.locks;
    let testLock = null;
    if (test.on) {
      locks = { ...state.locks };
      delete locks[1];
      testLock = (await loadTestLocks())[1] || null;
      if (testLock) locks[1] = testLock;
    }
    const raceNo = pickRace(race, locks);
    const notes = [];
    let live = null;
    let liveData = null;
    if (!locks[raceNo]) {
      liveData = await liveFor(raceNo, session, settings, test, known);
      if (liveData.error) notes.push("Sem resposta da cronometragem: " + liveData.error);
      if (liveData.results) live = { race: raceNo, results: liveData.results };
      else if (!liveData.error) notes.push(liveData.info.sessionId ? (liveData.ranking?.started === false ? "A prova ainda não largou." : "A cronometragem ainda não tem posições desta prova.") : "Sessão desta prova não encontrada no calendário da Griiip.");
    }
    for (const r of RACES) {
      if (r < raceNo && !locks[r]) notes.push(`P${r} ainda não foi travada: os pontos dela não entram na tabela.`);
    }
    const cs = computeChampionship({ base: BASE, locks, live });
    const mapping = (live?.results || []).map((r) => ({ number: r.number, name: r.name, key: r.key, kind: r.kind, note: r.note, position: r.position, laps: r.laps, scores: r.scores, reason: r.reason }));
    const extras = mapping.filter((m) => m.kind === "extra");
    const byName = mapping.filter((m) => m.kind === "nome" || m.kind === "alias");
    const conflicts = mapping.filter((m) => m.kind === "conflito");
    if (extras.length) notes.push(`Fora da planilha (entram com 0 ponto antes da etapa): ${extras.map((m) => `#${m.number} ${m.name}`).join(", ")}.`);
    if (byName.length) notes.push(`Ligados pelo nome (número diferente): ${byName.map((m) => `#${m.number} ${m.name} → #${m.key}`).join(", ")}.`);
    if (conflicts.length) notes.push(`Número igual, nome diferente: ${conflicts.map((m) => `#${m.number} ${m.name}`).join(", ")}.`);
    if (live && liveData?.info.test) notes.push("TESTE: a regra dos 75% não é aplicada no treino.");
    else if (live && liveData?.ranking && !liveData.ranking.lapsReliable) notes.push("Regra dos 75% não conferida: a captura de voltas ainda está incompleta.");
    const present = new Set((live?.results || []).map((r) => r.key));
    const absent = live ? BASE.drivers.filter((d) => !present.has(d.number)).map((d) => `#${d.number} ${d.name}`) : [];
    return {
      serverTime: Date.now(),
      persisted,
      race: raceNo,
      event: liveData?.info.event || "",
      test: { on: test.on, why: test.why, sessionId: test.sessionId, sessionName: test.sessionName, start: test.start, endsAt: test.endsAt, options: test.options, locked: !!testLock, p1Start: known.races?.[1]?.start || null },
      sessions: RACES.map((r) => ({ race: r, test: test.on && r === 1, locked: !!locks[r], lockedAt: locks[r]?.lockedAt || null, lockSource: locks[r]?.source || null, sessionId: (liveData?.info.races || {})[r]?.sessionId || null, start: (liveData?.info.races || {})[r]?.start || null })),
      live: live
        ? { race: raceNo, sessionId: liveData.info.sessionId, sessionName: liveData.ranking?.sessionName || "", test: !!liveData.info.test, started: !!liveData.ranking?.started, finished: !!liveData.ranking?.finished, updatedAt: liveData.ranking?.updatedAt || null, cars: live.results.length, winnerLaps: liveData.ranking?.winnerLaps || 0, lapsReliable: !!liveData.ranking?.lapsReliable }
        : null,
      sources: cs.sources,
      rows: cs.rows,
      notes,
      absent,
      mapping,
      settings,
      rkl: RKL,
      rules: RULES,
      _live: live,
      _locks: locks,
      _test: test.on,
    };
  }

  function publicView(snap) {
    const { _live, _locks, _test, ...rest } = snap;
    rest.rows = rest.rows.map(({ prior, endurance, rounds, ...row }) => row);
    return rest;
  }

  async function lock({ race, order, session }) {
    const raceNo = Number(race);
    if (!RACES.includes(raceNo)) return { status: 400, body: { error: "Prova inválida (1, 2 ou 3)" } };
    if (!store) return { status: 503, body: { error: "Sem banco de dados: não dá para travar" } };
    const state = await loadState();
    const { settings } = state;
    const known = await knownSessions();
    const test = await testStatus(known);
    const isTest = test.on && raceNo === 1; // no teste, a P1 trava só na área de teste
    const locks = isTest ? await loadTestLocks() : state.locks;
    if (locks[raceNo]) return { status: 409, body: { error: `P${raceNo} já está travada${isTest ? " (teste)" : ""}` } };
    const liveData = await liveFor(raceNo, session, settings, test, known);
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
    locks[raceNo] = { lockedAt: new Date().toISOString(), sessionId: liveData.info.sessionId, source: (Array.isArray(order) && order.length ? "ordem manual" : "ao vivo") + (isTest ? " · TESTE" : ""), results };
    if (isTest) await saveTestLocks(locks);
    else await saveLocks(locks);
    return { status: 200, body: { ok: true, race: raceNo, test: isTest, lockedAt: locks[raceNo].lockedAt, results: results.length } };
  }

  async function unlock({ race }) {
    const raceNo = Number(race);
    if (!RACES.includes(raceNo)) return { status: 400, body: { error: "Prova inválida (1, 2 ou 3)" } };
    if (!store) return { status: 503, body: { error: "Sem banco de dados" } };
    const test = await testStatus(await knownSessions());
    const isTest = test.on && raceNo === 1;
    const locks = isTest ? await loadTestLocks() : (await loadState()).locks;
    if (!locks[raceNo]) return { status: 404, body: { error: `P${raceNo} não está travada${isTest ? " (teste)" : ""}` } };
    delete locks[raceNo];
    if (isTest) await saveTestLocks(locks);
    else await saveLocks(locks);
    return { status: 200, body: { ok: true, race: raceNo, test: isTest } };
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
    await saveSettings(settings);
    return { status: 200, body: { ok: true, settings } };
  }

  /**
   * Liga, desliga ou zera o modo teste. `{on:false}` desliga e apaga tudo do teste (inclusive a trava de teste);
   * `{on:true, sessionId}` liga (e escolhe o treino); `{reset:true}` só apaga a trava de teste.
   */
  async function setTest(body) {
    if (!store) return { status: 503, body: { error: "Sem banco de dados" } };
    const known = await knownSessions();
    const stored = (await loadTest()) || {};
    if (body.sessionId !== undefined && body.sessionId !== null && body.sessionId !== "") {
      const id = Number(body.sessionId);
      if (!Number.isInteger(id) || id <= 0) return { status: 400, body: { error: "sessionId inválido" } };
      stored.sessionId = id;
    }
    if (body.on === true) {
      const { locks } = await loadState();
      if (locks[1]) return { status: 409, body: { error: "A P1 real já está travada: o teste não pode ser ligado" } };
      stored.on = true;
    } else if (body.on === false) {
      stored.on = false;
    }
    if (body.on === false || body.reset === true) await saveTestLocks({});
    await saveTest(stored);
    return { status: 200, body: { ok: true, test: await testStatus(known) } };
  }

  async function xlsx(opts) {
    const snap = await snapshot(opts);
    return buildChampionshipXlsx({ ...snap, live: snap._live, locks: snap._locks });
  }
  async function isTestNow() {
    return (await testStatus(await knownSessions())).on;
  }

  return { snapshot, publicView, lock, unlock, updateSettings, setTest, isTestNow, xlsx, mapCar: (car, aliases) => mapCar(BASE, car, aliases) };
}
