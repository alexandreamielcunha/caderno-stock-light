import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, sep, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { catalog, sessionDetail, sessionLaps } from "./sessions.js";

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

export function createApp() {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://localhost");
      if (url.pathname === "/api/health") {
        send(res, 200, { ok: true });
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
  createApp().listen(port, "0.0.0.0", () => {
    console.log(`Caderno em http://localhost:${port}`);
  });
}
