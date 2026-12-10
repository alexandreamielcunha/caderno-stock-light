/**
 * Campeonato ao vivo: pontos por posição (Art. 5.22), descartes (Art. 5.23), desempate (Art. 5.25),
 * regra dos 75% (Art. 5.26). Tudo puro: recebe a planilha-base, as corridas travadas e a ordem ao vivo.
 */

/** Carros da RKL em destaque (número da Griiip ou da planilha). */
export const RKL = ["17", "98", "63", "14", "28", "52"];
export const RACES = [1, 2, 3];
const BEST_OF = 2; // descartam-se as duas piores pontuações (N-2)

const clean = (v) => String(v ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
export function nameTokens(name) {
  return clean(name).split(/[^a-z]+/).filter(Boolean);
}

/** Nome da Griiip ("G.Koenigkan") compatível com o da planilha ("GABRIEL KOENIGKAN"): mesmo sobrenome e mesma inicial. */
export function nameCompatible(feedName, sheetName) {
  const f = nameTokens(feedName);
  const s = nameTokens(sheetName);
  if (!f.length || !s.length) return true;
  if (f.length === 1) return f[0] === s[s.length - 1] || f[0] === s[0];
  return f[f.length - 1] === s[s.length - 1] && f[0][0] === s[0][0];
}

/** Pontos da tabela da prova (race 1, 2 ou 3) para a posição; 0 acima do 20º. */
export function pointsFor(base, race, position) {
  const t = base.table?.[race] || base.table?.[String(race)] || [];
  return Number.isInteger(position) && position >= 1 ? Number(t[position - 1] ?? 0) : 0;
}

export function smallestSum(values, n = BEST_OF) {
  return [...values].sort((a, b) => a - b).slice(0, n).reduce((a, b) => a + b, 0);
}

/**
 * Liga o carro da cronometragem a um piloto da planilha.
 * 1) mesmo número e nome compatível; 2) mesmo nome (sobrenome + inicial) com outro número; 3) alias manual;
 * 4) mesmo número com nome diferente (conflito, mantém o número); 5) fora da planilha.
 */
export function mapCar(base, car, aliases = {}) {
  const number = String(car.number ?? "");
  const drivers = base.drivers;
  const alias = aliases[number];
  if (alias) {
    const d = drivers.find((x) => x.number === String(alias));
    if (d) return { key: d.number, kind: "alias", driver: d };
  }
  const same = drivers.find((d) => d.number === number);
  if (same && nameCompatible(car.name, same.name)) return { key: same.number, kind: "numero", driver: same };
  const byName = drivers.filter((d) => car.name && nameTokens(car.name).length >= 2 && nameCompatible(car.name, d.name));
  if (byName.length === 1) return { key: byName[0].number, kind: "nome", driver: byName[0], note: `número ${number} na cronometragem, ${byName[0].number} na planilha` };
  if (same) return { key: same.number, kind: "conflito", driver: same, note: `nome na cronometragem: ${car.name}` };
  return { key: "x:" + number, kind: "extra", driver: null };
}

/**
 * Pontos de uma corrida (ordem de chegada ou projeção atual).
 * cars: [{ number, name, position, laps? }]; opts: { race, noScore:[numbers], shift, winnerLaps, lapsReliable, aliases }.
 */
export function raceResults(base, cars, opts = {}) {
  const race = opts.race || 1;
  const noScore = new Set((opts.noScore || []).map(String));
  const ordered = [...cars].filter((c) => Number(c.position) >= 1).sort((a, b) => a.position - b.position);
  const winnerLaps = opts.winnerLaps ?? (ordered[0]?.laps || 0);
  const minLaps = Math.floor(winnerLaps * 0.75);
  const rows = ordered.map((c) => {
    const m = mapCar(base, c, opts.aliases);
    const out = { key: m.key, number: String(c.number), name: c.name || m.driver?.name || "", position: c.position, laps: c.laps ?? null, kind: m.kind, note: m.note || "", points: 0, scores: true, reason: "" };
    if (noScore.has(String(c.number)) || noScore.has(String(m.key))) {
      out.scores = false;
      out.reason = "não pontua (convidado/substituto, Arts. 4.4, 4.5 e 4.6)";
    } else if (opts.lapsReliable && winnerLaps >= 1 && c.laps != null && c.laps < minLaps) {
      out.scores = false;
      out.reason = `menos de 75% das voltas do vencedor (${c.laps} de ${winnerLaps}; mínimo ${minLaps}), Art. 5.26`;
    }
    return out;
  });
  let rank = 0;
  for (const r of rows) {
    if (opts.shift) {
      if (!r.scores) continue;
      rank += 1;
      r.points = pointsFor(base, race, rank);
    } else {
      r.points = r.scores ? pointsFor(base, race, r.position) : 0;
    }
  }
  return rows;
}

const zero = (n) => Array.from({ length: n }, () => 0);

/**
 * Classificação do campeonato.
 * locks: { 1: { results:[{key, number, name, position, points}] }, ... }
 * live: { race, results:[...] } com o mesmo formato de raceResults (corrida ainda não travada).
 */
export function computeChampionship({ base, locks = {}, live = null, teamsBefore = {} }) {
  const sources = {};
  for (const r of RACES) {
    if (locks[r]?.results) sources[r] = { kind: "travada", results: locks[r].results };
    else if (live && live.race === r) sources[r] = { kind: "ao vivo", results: live.results };
  }
  const entries = new Map();
  base.drivers.forEach((d, i) => {
    entries.set(d.number, {
      key: d.number, number: d.number, name: d.name, extra: false, sheetRow: d.row, order: i,
      prior: d.rounds.slice(0, 15), endurance: d.rounds.slice(15), rounds: d.rounds.slice(),
    });
  });
  for (const r of RACES) {
    for (const res of sources[r]?.results || []) {
      if (entries.has(res.key)) continue;
      entries.set(res.key, {
        key: res.key, number: String(res.number), name: res.name || "#" + res.number, extra: true, sheetRow: null, order: 1000 + entries.size,
        prior: zero(15), endurance: zero(2), rounds: zero(17),
      });
    }
  }
  const rows = [...entries.values()].map((e) => {
    const race = {};
    const pos = {};
    let roundPts = 0;
    for (const r of RACES) {
      const hit = sources[r]?.results.find((x) => x.key === e.key);
      if (!sources[r]) { race[r] = null; continue; }
      race[r] = hit ? hit.points : 0;
      pos[r] = hit ? hit.position : null;
      roundPts += race[r];
    }
    const base0 = e.prior.reduce((a, b) => a + b, 0) + e.endurance.reduce((a, b) => a + b, 0);
    const beforeFinal = base0 - smallestSum(e.prior);
    const candidates = sources[1] ? [...e.prior, race[1]] : e.prior;
    const discards = smallestSum(candidates);
    const total = base0 + roundPts;
    return {
      key: e.key, number: e.number, name: e.name, extra: e.extra, sheetRow: e.sheetRow, order: e.order,
      rkl: RKL.includes(e.number),
      before: beforeFinal, beforeTotal: base0, race, positions: pos, roundPts, total, discards, final: total - discards,
      prior: e.prior, endurance: e.endurance, rounds: e.rounds,
    };
  });
  // Posição antes da etapa: pontos finais (após descartes) e, no empate, a ordem da planilha.
  [...rows].sort((a, b) => b.before - a.before || a.order - b.order).forEach((r, i) => { r.beforeRank = i + 1; });
  const counts = (r) => {
    const c = zero(20);
    for (const p of Object.values(r.positions)) if (Number.isInteger(p) && p >= 1 && p <= 20) c[p - 1] += 1;
    return c;
  };
  const lastPos = (r) => {
    for (const k of [3, 2, 1]) if (sources[k] && r.positions[k]) return r.positions[k];
    return 99;
  };
  rows.forEach((r) => { r._counts = counts(r); r._last = lastPos(r); });
  rows.sort((a, b) => {
    if (b.final !== a.final) return b.final - a.final;
    if (b.total !== a.total) return b.total - a.total; // Art. 5.25 a: pontos sem descartes
    for (let i = 0; i < 20; i += 1) if (b._counts[i] !== a._counts[i]) return b._counts[i] - a._counts[i]; // b, c: vitórias, segundos...
    if (a._last !== b._last) return a._last - b._last; // d: melhor posição na última prova
    return a.beforeRank - b.beforeRank;
  });
  rows.forEach((r, i) => {
    r.rank = i + 1;
    r.delta = r.beforeRank - r.rank;
    r.gapLeader = rows[0].final - r.final;
    r.gapAhead = i ? rows[i - 1].final - r.final : 0;
    delete r._counts;
    delete r._last;
  });
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const teams = (base.teams || []).map((t) => {
    const members = t.cars.map((n) => byKey.get(n)).filter(Boolean);
    const racePts = members.reduce((s, m) => s + m.roundPts, 0);
    const before = Number(teamsBefore[t.name] ?? t.before ?? 0) || 0;
    return { name: t.name, row: t.row, cars: t.cars, members: members.map((m) => ({ number: m.number, name: m.name })), before, racePts, total: before + racePts, byRace: RACES.map((r) => (sources[r] ? members.reduce((s, m) => s + (m.race[r] || 0), 0) : null)) };
  });
  const order = new Map(teams.map((t, i) => [t.name, i]));
  teams.sort((a, b) => b.total - a.total || b.racePts - a.racePts || order.get(a.name) - order.get(b.name));
  teams.forEach((t, i) => { t.rank = i + 1; });
  return { rows, teams, sources: Object.fromEntries(Object.entries(sources).map(([k, v]) => [k, v.kind])) };
}
