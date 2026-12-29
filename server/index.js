import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, sep, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash, timingSafeEqual } from "node:crypto";
import { cleanRecord } from "../lib/sync.js";
import { setLiveStore } from "./griiip.js";
import { catalog, sessionDetail, sessionLaps } from "./sessions.js";
import { createCampeonato } from "./campeonato.js";
import { openStoreForService } from "./store.js";

const ROOT = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(ROOT, "..", "public");
const LIB = join(ROOT, "..", "lib");
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
};

function send(res, status, body, type = "application/json; charset=utf-8") {
  const payload = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    "content-type": type,
    "cache-control": "no-store",
  });
  res.end(payload);
}

function resolveStatic(root, rel) {
  if (!rel || rel.includes("\0")) return null;
  const parts = rel.split(/[/\\]/).filter((part) => part && part !== ".");
  if (!parts.length || parts.some((part) => part === "..")) return null;
  const path = join(root, ...parts);
  const rootWithSep = root.endsWith(sep) ? root : root + sep;
  if (!path.startsWith(rootWithSep)) return null;
  return path;
}

async function serveStatic(res, root, rel) {
  const path = resolveStatic(root, rel);
  if (!path) {
    send(res, 404, "Não encontrado", "text/plain; charset=utf-8");
    return;
  }
  try {
    const info = await stat(path);
    if (!info.isFile()) throw new Error("não é arquivo");
  } catch {
    send(res, 404, "Não encontrado", "text/plain; charset=utf-8");
    return;
  }
  res.writeHead(200, {
    "content-type": TYPES[extname(path)] || "application/octet-stream",
    "cache-control": "no-cache",
  });
  createReadStream(path).pipe(res);
}

const MAX_BODY = 5 * 1024 * 1024;

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error("Corpo grande demais"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const digest = (v) => createHash("sha256").update(String(v)).digest();
function keyOk(given, expected) {
  return !!given && !!expected && timingSafeEqual(digest(given), digest(expected));
}

/** POST /api/sync: recebe registros do aparelho, funde por updatedAt e devolve o que mudou. */
async function handleSync(req, res, { store, syncKey }) {
  if (req.method !== "POST") {
    send(res, 405, { error: "Use POST" });
    return;
  }
  const expected = syncKey();
  if (!expected) {
    send(res, 503, { error: "Sincronização não configurada" });
    return;
  }
  if (!keyOk(req.headers["x-sync-key"], expected)) {
    send(res, 401, { error: "Chave inválida" });
    return;
  }
  if (!store) {
    send(res, 503, { error: "Sem banco de dados" });
    return;
  }
  let body;
  try {
    body = JSON.parse((await readBody(req)) || "{}");
  } catch (error) {
    send(res, error.status || 400, { error: error.status ? error.message : "JSON inválido" });
    return;
  }
  const now = Date.now();
  if (Array.isArray(body.purge)) {
    // Limpeza de registros de teste ponta a ponta: só ids com prefixo "e2e-".
    if (body.purge.length > 100 || !body.purge.every((id) => /^e2e-[\w.-]{1,60}$/.test(String(id)))) {
      send(res, 400, { error: "Só ids de teste (e2e-) podem ser apagados de vez" });
      return;
    }
    await store.purge(body.purge.map(String));
    send(res, 200, { purged: body.purge.length });
    return;
  }
  const list = Array.isArray(body.records) ? body.records : [];
  if (list.length > 500) {
    send(res, 413, { error: "Registros demais" });
    return;
  }
  const records = list.map((r) => cleanRecord(r, now));
  if (records.some((r) => !r)) {
    send(res, 400, { error: "Registro inválido" });
    return;
  }
  const epoch = await store.epoch();
  await store.upsert(records);
  const since = body.epoch === epoch ? body.since : 0;
  const changes = await store.changes(since);
  send(res, 200, { epoch, rev: changes.rev, serverTime: Date.now(), records: changes.records });
}

/** Rotas de escrita do campeonato: exigem a chave da equipe. Devolve o corpo JSON ou null se já respondeu. */
async function guardedBody(req, res, syncKey) {
  if (req.method !== "POST") {
    send(res, 405, { error: "Use POST" });
    return null;
  }
  const expected = syncKey();
  if (!expected) {
    send(res, 503, { error: "Chave da equipe não configurada" });
    return null;
  }
  if (!keyOk(req.headers["x-sync-key"], expected)) {
    send(res, 401, { error: "Chave inválida" });
    return null;
  }
  try {
    return JSON.parse((await readBody(req)) || "{}");
  } catch (error) {
    send(res, error.status || 400, { error: error.status ? error.message : "JSON inválido" });
    return null;
  }
}

export function createApp({ store = null, syncKey = () => process.env.SYNC_KEY || "", championship = null, backend = null } = {}) {
  if (store) setLiveStore(store);
  const champ = championship || createCampeonato({ store });
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://localhost");
      if (url.pathname === "/api/campeonato") {
        const snap = await champ.snapshot({ race: url.searchParams.get("race"), session: url.searchParams.get("session") || "" });
        send(res, 200, champ.publicView(snap));
        return;
      }
      if (url.pathname === "/api/campeonato.xlsx") {
        const file = await champ.xlsx({ race: url.searchParams.get("race"), session: url.searchParams.get("session") || "" });
        const testing = champ.isTestNow ? await champ.isTestNow() : false;
        res.writeHead(200, {
          "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "content-disposition": `attachment; filename="${testing ? "TESTE-" : ""}campeonato-stock-light-2026.xlsx"`,
          "cache-control": "no-store",
        });
        res.end(file);
        return;
      }
      if (url.pathname === "/api/campeonato/lock" || url.pathname === "/api/campeonato/unlock" || url.pathname === "/api/campeonato/settings" || url.pathname === "/api/campeonato/test") {
        const body = await guardedBody(req, res, syncKey);
        if (!body) return;
        const out = url.pathname.endsWith("/lock") ? await champ.lock(body) : url.pathname.endsWith("/unlock") ? await champ.unlock(body) : url.pathname.endsWith("/test") ? await champ.setTest(body) : await champ.updateSettings(body);
        send(res, out.status, out.body);
        return;
      }
      if (url.pathname === "/campeonato") {
        await serveStatic(res, PUBLIC, "campeonato.html");
        return;
      }
      if (url.pathname === "/api/health") {
        const body = { ok: true, sync: !!store && !!syncKey() };
        if (backend) body.backend = backend;
        send(res, 200, body);
        return;
      }
      if (url.pathname === "/api/sync") {
        await handleSync(req, res, { store, syncKey });
        return;
      }
      if (url.pathname === "/api/catalog") {
        send(res, 200, await catalog());
        return;
      }
      if (url.pathname === "/api/session") {
        send(res, 200, await sessionDetail(url.searchParams.get("id") || ""));
        return;
      }
      if (url.pathname === "/api/laps") {
        const id = url.searchParams.get("id") || "";
        const car = url.searchParams.get("car") || "";
        const drip = url.searchParams.get("drip") === "1";
        const reset = url.searchParams.get("reset") === "1";
        send(res, 200, await sessionLaps(id, car, { drip, reset }));
        return;
      }
      if (url.pathname.startsWith("/lib/")) {
        await serveStatic(res, LIB, url.pathname.slice("/lib/".length));
        return;
      }
      const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      await serveStatic(res, PUBLIC, rel);
    } catch (error) {
      send(res, 500, { error: error.message || "Erro interno" });
    }
  });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const port = Number(process.env.PORT) || 8787;
  const { store, backend } = await openStoreForService();
  createApp({ store, backend }).listen(port, "0.0.0.0", () => {
    console.log(`Caderno em http://localhost:${port}`);
  });
}
