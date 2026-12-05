/** Converte 21.480, 21,480 ou 1:02.350 em milissegundos. */
export function parse(t) {
  const m = String(t ?? "").trim().replace(",", ".").match(/^(?:(\d+):)?(\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const ms = Math.round(((+m[1] || 0) * 60 + +m[2]) * 1000);
  return ms > 0 ? ms : null;
}

export function fmt(ms) {
  if (ms == null) return "–";
  const m = Math.floor(ms / 60000);
  const s = ((ms % 60000) / 1000).toFixed(3);
  return m ? m + ":" + s.padStart(6, "0") : s;
}

export function num(v) {
  const t = String(v ?? "").trim().replace(/\s/g, "").replace(",", ".");
  if (!t || !/^[-+]?\d+(?:\.\d+)?$/.test(t)) return null;
  return Number(t);
}

export function fmtDelta(d) {
  if (d == null || Number.isNaN(d)) return "";
  const sign = d > 0 ? "+" : d < 0 ? "−" : "";
  const abs = Math.abs(d);
  let s = String(Math.round(abs * 1000) / 1000);
  if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  s = s.replace(".", ",");
  return "Δ " + sign + (d === 0 ? "0" : s);
}

/** Diferença da pressão de chegada em relação à de saída. */
export function pressureDelta(initial, final) {
  const a = num(initial);
  const b = num(final);
  const ia = String(initial ?? "").trim();
  const ib = String(final ?? "").trim();
  if (a == null || b == null) {
    if (!ia || !ib) return { text: "", changed: false };
    return { text: "", changed: ia !== ib };
  }
  const d = Math.round((b - a) * 1000) / 1000;
  return { text: fmtDelta(d), changed: d !== 0 };
}
