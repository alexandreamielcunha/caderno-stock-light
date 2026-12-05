function totalOf(lap) {
  if (!lap?.t || lap.t.length < 3 || lap.t.some((x) => x == null || x <= 0)) return null;
  return lap.t[0] + lap.t[1] + lap.t[2];
}

/**
 * Separa as voltas em saídas. Uma volta fica fora da tabela, e abre uma saída
 * nova na volta seguinte, quando falta um trecho, quando a cronometragem marca
 * box, ou quando o tempo completo é bem mais lento que a mediana da sessão.
 */
export function splitStints(laps, { pitLaps = [] } = {}) {
  const ordered = [...(laps || [])].sort((a, b) => a.lap - b.lap);
  const totals = ordered.map(totalOf).filter((x) => x != null).sort((a, b) => a - b);
  const median = totals.length ? totals[Math.floor((totals.length - 1) / 2)] : null;
  const pits = new Set((pitLaps || []).filter((n) => Number(n) >= 1).map(Number));
  const excluded = [];
  const stints = [];
  let cur = null;

  for (const lap of ordered) {
    const reasons = [];
    if (totalOf(lap) == null) reasons.push("trecho");
    if (pits.has(Number(lap.lap))) reasons.push("box");
    const total = totalOf(lap);
    if (median && total && total >= median * 1.4 && total - median >= 20000) reasons.push("lenta");
    if (reasons.length) {
      excluded.push({ lap: lap.lap, reasons });
      cur = null;
      continue;
    }
    if (!cur) {
      cur = { from: lap.lap, to: lap.lap, laps: [] };
      stints.push(cur);
    }
    cur.laps.push({ lap: lap.lap, t: lap.t.slice(0, 3) });
    cur.to = lap.lap;
  }

  return { stints, excluded, median };
}
