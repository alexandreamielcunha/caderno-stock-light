let last = 0;

/** Id numérico único entre aparelhos e crescente no tempo (cabe em inteiro seguro). */
export function newId(now = Date.now(), rnd = Math.random) {
  let id = Math.floor(now) * 1000 + Math.floor(rnd() * 1000);
  if (id <= last) id = last + 1;
  last = id;
  return id;
}

/** Instante de criação aproximado de um id (antigo: Date.now(); novo: Date.now()*1000+n). */
export function idTime(id) {
  const n = Number(id);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n > 1e14) return Math.floor(n / 1000);
  if (n > 1e12) return n;
  return null;
}
