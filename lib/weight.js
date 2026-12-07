import { num } from "./time.js";

export const WEIGHT_KEYS = ["wDE", "wDD", "wTE", "wTD"];

/** Cross = (DD + TE) / soma dos 4 cantos × 100. Sem os quatro valores, ou soma zero, devolve null. */
export function crossWeight(set) {
  const de = num(set?.wDE);
  const dd = num(set?.wDD);
  const te = num(set?.wTE);
  const td = num(set?.wTD);
  if (de == null || dd == null || te == null || td == null) return null;
  const sum = de + dd + te + td;
  if (sum === 0) return null;
  return (dd + te) / sum * 100;
}

export function formatCross(pct) {
  if (pct == null || Number.isNaN(pct)) return "–";
  return pct.toFixed(1).replace(".", ",") + "%";
}

/** Soma dos 4 cantos + peso do piloto. Sem todos os valores, devolve null. */
export function totalWeight(set) {
  const de = num(set?.wDE);
  const dd = num(set?.wDD);
  const te = num(set?.wTE);
  const td = num(set?.wTD);
  const piloto = num(set?.piloto);
  if (de == null || dd == null || te == null || td == null || piloto == null) return null;
  return de + dd + te + td + piloto;
}

export function formatKg(n) {
  if (n == null || Number.isNaN(n)) return "–";
  const t = Math.round(n * 10) / 10;
  return Number.isInteger(t) ? String(t) : t.toFixed(1).replace(".", ",");
}
