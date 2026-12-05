const BASE = "https://crono.audacetech.com.br";
const UA = "Mozilla/5.0 (compatible; CadernoStockLight/1.0)";

function decode(s) {
  return String(s)
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

async function getText(url) {
  const res = await fetch(url, { headers: { "user-agent": UA, accept: "text/html,text/csv,*/*" }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`${url} respondeu ${res.status}`);
  return res.text();
}

export function extractCalendar(html) {
  const m = String(html).match(/<script id="sm-aovivo"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) throw new Error("Calendário da Audace sem o bloco sm-aovivo");
  return JSON.parse(m[1]);
}

export function extractCsvSessions(html, pageUrl) {
  const sessions = [];
  let name = "";
  const re = /<div class="sg-nome"><b>([^<]*)<\/b><\/div>|<a class="fbtn"[^>]*href="([^"]+)"[^>]*>([^<]*)<\/a>/g;
  let match;
  while ((match = re.exec(html))) {
    if (match[1] != null) {
      name = decode(match[1]).trim();
      continue;
    }
    const href = match[2];
    const label = decode(match[3] || "");
    if (!name || !href.includes(".csv")) continue;
    if (!/volta/i.test(label) && !/lap|vav/i.test(href)) continue;
    const url = new URL(href, pageUrl);
    url.search = "";
    const path = url.pathname.replace(/^\//, "");
    sessions.push({ name, path, href: url.href });
  }
  return sessions;
}

export function safeCsvPath(path) {
  if (typeof path !== "string") return null;
  if (!/^arquivos\/[A-Za-z0-9._/-]+\.csv$/.test(path)) return null;
  if (path.includes("..")) return null;
  return path;
}

let catalogCache = null;
let catalogAt = 0;

export async function audaceCatalog({ force = false } = {}) {
  if (!force && catalogCache && Date.now() - catalogAt < 10 * 60 * 1000) return catalogCache;
  const home = await getText(`${BASE}/ao-vivo/`);
  const cal = extractCalendar(home);
  const today = new Date().toISOString().slice(0, 10);
  const etapas = [];
  for (const ev of cal.eventos || []) {
    for (const et of ev.etapas || []) {
      if (!/stock light/i.test(et.nome || "")) continue;
      const pageUrl = new URL(et.href, `${BASE}/ao-vivo/`).href;
      etapas.push({ ...ev, etapa: et, pageUrl });
    }
  }
  const pages = await Promise.all(etapas.map(async (et) => {
    try {
      const html = await getText(et.pageUrl);
      return { et, sessions: extractCsvSessions(html, et.pageUrl), error: null };
    } catch (error) {
      return { et, sessions: [], error: error.message };
    }
  }));
  const events = pages.map(({ et, sessions, error }) => ({
    label: `${et.etapa.nome} · ${et.circuito}`,
    detail: et.periodo,
    error,
    sessions: sessions.map((s) => ({
      id: `audace:${s.path}`,
      label: s.name,
      detail: et.periodo,
      live: false,
      replay: false,
    })),
  })).filter((ev) => ev.sessions.length || ev.error);

  const upcomingEvent = (cal.eventos || []).find((ev) => ev.fim >= today);
  let upcoming = null;
  if (upcomingEvent) {
    const hasSl = (upcomingEvent.etapas || []).some((et) => /stock light/i.test(et.nome || ""));
    upcoming = {
      circuito: upcomingEvent.circuito,
      uf: upcomingEvent.uf,
      periodo: upcomingEvent.periodo,
      published: hasSl,
    };
  }
  catalogCache = { events, upcoming };
  catalogAt = Date.now();
  return catalogCache;
}

const csvCache = new Map();

export async function loadAudaceCsv(path) {
  const safe = safeCsvPath(path);
  if (!safe) throw new Error("Caminho de CSV inválido");
  const hit = csvCache.get(safe);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.text;
  const text = await getText(`${BASE}/${safe}`);
  csvCache.set(safe, { at: Date.now(), text });
  return text;
}
