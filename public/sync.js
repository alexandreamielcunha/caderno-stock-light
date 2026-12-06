import { applyRemote, markPushed, outbox, stamp } from "/lib/sync.js";

const KEY_LS = "slt1key";
const TRACK_LS = "slt1sync";
const fresh = () => ({ rev: 0, epoch: "", pushed: {}, hashes: {}, offset: 0, pulls: 0 });

/** Guarda a chave do link da equipe (?k=...) e tira ela do endereço. */
function captureKey() {
  try {
    const url = new URL(location.href);
    const k = url.searchParams.get("k");
    if (k) {
      localStorage.setItem(KEY_LS, k);
      url.searchParams.delete("k");
      history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
  } catch { /* sem localStorage */ }
}

function loadTrack() {
  try {
    const t = JSON.parse(localStorage.getItem(TRACK_LS));
    if (t && typeof t === "object") return { ...fresh(), ...t, pushed: t.pushed || {}, hashes: t.hashes || {} };
  } catch { /* começa do zero */ }
  return fresh();
}

const LABELS = {
  none: ["não sincronizado", "Abra o link da equipe (com a chave) para sincronizar entre aparelhos."],
  off: ["não sincronizado", "O servidor está sem sincronização no momento."],
  syncing: ["Sincronizando…", ""],
  ok: ["Sincronizado", ""],
  offline: ["Offline", "Sem conexão: as alterações ficam salvas e sobem quando a rede voltar."],
  badkey: ["Chave inválida", "Abra de novo o link da equipe."],
};

/**
 * Sincroniza o caderno com o servidor: o localStorage segue como cache e fila de envio.
 * getState() devolve o caderno em uso; persist() grava no localStorage; onRemote() redesenha.
 */
export function createSync({ getState, persist, onRemote }) {
  captureKey();
  let key = "";
  try { key = localStorage.getItem(KEY_LS) || ""; } catch { /* sem localStorage */ }
  const track = loadTrack();
  let timer = 0;
  let running = false;
  let again = false;

  const now = () => Date.now() + (track.offset || 0);
  const saveTrack = () => { try { localStorage.setItem(TRACK_LS, JSON.stringify(track)); } catch { /* cheio */ } };
  function show(kind) {
    const el = document.getElementById("sync");
    if (!el) return;
    const [text, title] = LABELS[kind];
    el.textContent = text;
    el.title = title;
    el.classList.toggle("bad", kind === "badkey");
  }

  function schedule() {
    if (!key) return;
    clearTimeout(timer);
    timer = setTimeout(run, 1500);
  }

  /** Chamado a cada save(): carimba o que mudou e agenda o envio. */
  function touch() {
    stamp(getState(), track, now());
    saveTrack();
    if (key && outbox(getState(), track.pushed).length) schedule();
  }

  async function run() {
    if (!key) { show("none"); return; }
    if (running) { again = true; return; }
    if (typeof navigator !== "undefined" && navigator.onLine === false) { show("offline"); return; }
    running = true;
    show("syncing");
    try {
      const S = getState();
      stamp(S, track, now());
      const sent = outbox(S, track.pushed);
      const full = track.pulls % 8 === 0;
      const res = await fetch("/api/sync", {
        method: "POST",
        headers: { "content-type": "application/json", "x-sync-key": key },
        body: JSON.stringify({ since: full ? 0 : track.rev, epoch: track.epoch, records: sent }),
        signal: AbortSignal.timeout(30000),
      });
      if (res.status === 401) { show("badkey"); return; }
      if (res.status === 503) { show("off"); return; }
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      if (Number.isFinite(data.serverTime)) track.offset = data.serverTime - Date.now();
      markPushed(track, sent);
      if (track.epoch && data.epoch !== track.epoch) {
        // Banco novo (por exemplo, recriado): sobe tudo de novo, o merge por id não duplica.
        track.pushed = {};
        track.rev = 0;
        again = true;
      }
      track.epoch = data.epoch;
      stamp(S, track, now()); // edições feitas enquanto a requisição estava no ar
      const changed = applyRemote(S, track, data.records, now());
      track.rev = data.rev;
      track.pulls += 1;
      stamp(S, track, now());
      saveTrack();
      if (changed) {
        persist();
        onRemote();
      }
      show("ok");
      if (outbox(S, track.pushed).length) again = true;
    } catch {
      show("offline");
    } finally {
      running = false;
      if (again) {
        again = false;
        setTimeout(run, 400);
      }
    }
  }

  function start() {
    show(key ? "syncing" : "none");
    if (!key) return;
    run();
    setInterval(() => { if (!document.hidden) run(); }, 15000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) run(); });
    window.addEventListener("focus", run);
    window.addEventListener("online", run);
    window.addEventListener("offline", () => show("offline"));
  }

  return { touch, run, start, hasKey: () => !!key };
}
