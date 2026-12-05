function orderLaps(laps) {
  const numbered = laps.filter((l) => l.lap != null);
  const manual = laps.filter((l) => l.lap == null);
  numbered.sort((a, b) => a.lap - b.lap);
  return [...numbered, ...manual];
}

/**
 * Coloca voltas importadas nas saídas. A mesma chave nunca entra duas vezes.
 * A primeira saída vazia (sem voltas) recebe o primeiro stint e conserva o acerto
 * que já estava digitado. Saídas novas copiam o setup inicial e nascem com o final vazio.
 */
export function applyImport(state, incoming) {
  if (!state.ss) state.ss = [];
  if (!Array.isArray(state.hiddenKeys)) state.hiddenKeys = [];
  const hidden = new Set(state.hiddenKeys);
  const seen = new Map();
  for (const s of state.ss) {
    for (const lap of s.laps || []) if (lap.key) seen.set(lap.key, s);
  }

  let added = 0;
  let updated = 0;
  let created = 0;
  let skipped = 0;
  let reused = false;
  const touched = [];
  let nextId = state.ss.reduce((m, s) => Math.max(m, Number(s.id) || 0), 0);

  for (const stint of incoming.stints || []) {
    const laps = stint.laps || [];
    let run = state.ss.find((s) => s.autoKey === stint.key)
      || state.ss.find((s) => (s.laps || []).some((l) => l.key && laps.some((x) => x.key === l.key)));

    if (!run && !reused) {
      const open = state.ss.find((s) => s.id === state.cur && !s.autoKey && (s.laps || []).length === 0)
        || state.ss.find((s) => !s.autoKey && (s.laps || []).length === 0);
      if (open) {
        run = open;
        run.autoKey = stint.key;
        reused = true;
      }
    }

    if (!run) {
      const prev = state.ss[state.ss.length - 1];
      nextId += 1;
      run = {
        id: nextId,
        name: "Saída " + (state.ss.length + 1),
        set: prev?.set ? { ...prev.set } : {},
        final: {},
        notes: "",
        laps: [],
        autoKey: stint.key,
      };
      state.ss.push(run);
      created += 1;
    }

    run.meta = {
      car: incoming.car,
      carName: incoming.carName || "",
      sessionId: incoming.sessionId,
      from: stint.from,
      to: stint.to,
    };
    if (!touched.includes(run.id)) touched.push(run.id);

    for (const lap of laps) {
      if (!lap.key) continue;
      if (hidden.has(lap.key)) {
        skipped += 1;
        continue;
      }
      const host = seen.get(lap.key);
      if (host) {
        const cur = host.laps.find((l) => l.key === lap.key);
        if (cur && cur.t.join(",") !== lap.t.join(",")) {
          cur.t = lap.t.slice(0, 3);
          cur.lap = lap.lap;
          updated += 1;
        }
        continue;
      }
      run.laps.push({ t: lap.t.slice(0, 3), key: lap.key, lap: lap.lap });
      seen.set(lap.key, run);
      added += 1;
    }
    run.laps = orderLaps(run.laps);
  }

  return { added, updated, created, skipped, touched };
}
