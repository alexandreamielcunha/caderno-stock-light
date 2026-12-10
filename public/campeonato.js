const KEY_LS = "slt1key";
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// O link da equipe (?k=...) é o mesmo do caderno: guarda a chave e tira ela do endereço.
try {
  const url = new URL(location.href);
  const k = url.searchParams.get("k");
  if (k) {
    localStorage.setItem(KEY_LS, k);
    url.searchParams.delete("k");
    history.replaceState(null, "", url.pathname + url.search + url.hash);
  }
} catch { /* sem localStorage */ }
const key = () => { try { return localStorage.getItem(KEY_LS) || ""; } catch { return ""; } };

let chosen = null; // prova escolhida pelo usuário (null = automática)
let snap = null;
let busy = false;
let orderRace = 0;
let settingsLoaded = false;

const fmtGap = (n) => (n > 0 ? "−" + n : "–");
function delta(d) {
  if (d > 0) return `<span class="up2">▲${d}</span>`;
  if (d < 0) return `<span class="dn2">▼${-d}</span>`;
  return '<span class="mut">=</span>';
}

function renderTabs(s) {
  $("races").innerHTML = s.sessions.map((x) => {
    const live = s.live && s.race === x.race;
    const tag = x.locked ? "✓ travada" : live ? (s.live.finished ? "bandeirada" : s.live.started ? "ao vivo" : "aguardando") : "";
    return `<button class="tab" type="button" data-race="${x.race}" aria-pressed="${x.race === s.race}">P${x.race}${tag ? `<small>${tag}</small>` : ""}</button>`;
  }).join("");
}

function renderLive(s) {
  const at = s.live?.updatedAt ? new Date(s.live.updatedAt).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo" }) : "";
  let text;
  if (s.sessions[s.race - 1].locked) text = `P${s.race} travada (${s.sessions[s.race - 1].lockSource || ""}). Mostrando o resultado gravado.`;
  else if (!s.live) text = `P${s.race}: sem posições da cronometragem ainda. A tabela mostra só as provas já travadas.`;
  else if (s.live.finished) text = `P${s.race} · bandeirada · ${s.live.cars} carros · ${s.live.sessionName || ""}${at ? " · atualizado " + at : ""}. Confira com o resultado oficial e trave.`;
  else if (s.live.started) text = `P${s.race} ao vivo · ${s.live.cars} carros · volta ${s.live.winnerLaps || "–"} do líder${at ? " · atualizado " + at : ""}. Pontos se a prova acabasse agora.`;
  else text = `P${s.race}: ainda não largou.`;
  $("live").textContent = text;
}

function renderTable(s) {
  const head = "<tr><th>Pos</th><th>Piloto</th><th>Etapa</th><th>Final</th><th>Δ pos</th><th>Total</th><th>Líder</th><th>Frente</th><th>#</th><th>Antes</th><th>Provas</th></tr>";
  const body = s.rows.map((r) => {
    const provas = [1, 2, 3].map((k) => (r.race[k] == null ? "–" : r.race[k])).join(" · ");
    return `<tr data-n="${esc(r.number)}" class="${r.rkl ? "rkl" : ""}${r.extra ? " extra" : ""}"><td>${r.rank}</td><td>${esc(r.name)}${r.extra ? ' <span class="mut" title="Fora da planilha: entra com 0 ponto antes da etapa">*</span>' : ""}</td><td>${r.roundPts}</td><td class="fin">${r.final}</td><td>${delta(r.delta)}</td><td>${r.total}</td><td>${fmtGap(r.gapLeader)}</td><td>${fmtGap(r.gapAhead)}</td><td>${esc(r.number)}</td><td class="mut">${r.before}</td><td class="mut">${provas}</td></tr>`;
  }).join("");
  $("table").innerHTML = head + body;
  $("teams").innerHTML = "<tr><th>Pos</th><th>Equipe</th><th>Etapa</th><th>Total</th><th>Carros</th><th>Antes</th><th>Provas</th></tr>" + s.teams.map((t) => `<tr><td>${t.rank}</td><td>${esc(t.name)}</td><td>${t.racePts}</td><td class="fin">${t.total}</td><td class="mut">${t.members.map((m) => "#" + esc(m.number)).join(" + ")}</td><td class="mut">${t.before}</td><td class="mut">${t.byRace.map((v) => (v == null ? "–" : v)).join(" · ")}</td></tr>`).join("");
}

function renderMapping(s) {
  $("mapping").innerHTML = "<tr><th>Pos</th><th>Cronometragem</th><th>#</th><th>Planilha</th><th>Ligação</th></tr>" + s.mapping.map((m) => {
    const kind = { numero: "número", nome: "nome", alias: "ajuste manual", conflito: "número (nome diferente)", extra: "fora da planilha" }[m.kind] || m.kind;
    return `<tr><td>${m.position}</td><td>${esc(m.name)}</td><td>${esc(m.number)}</td><td>${m.kind === "extra" ? "–" : "#" + esc(m.key)}</td><td class="mut">${kind}${m.scores ? "" : " · não pontua: " + esc(m.reason)}</td></tr>`;
  }).join("");
}

function renderAdmin(s) {
  const has = !!key();
  $("admin").hidden = !has;
  if (!has) return;
  const locked = s.sessions[s.race - 1].locked;
  $("lock").hidden = locked;
  $("unlock").hidden = !locked;
  $("lock").textContent = `Travar P${s.race}`;
  $("unlock").textContent = `Destravar P${s.race}`;
  if (orderRace !== s.race && !locked) {
    orderRace = s.race;
    $("order").value = s.mapping.map((m) => m.number).join(", ");
  }
  if (!settingsLoaded) {
    settingsLoaded = true;
    $("noscore").value = (s.settings.noScore || []).join(", ");
    $("shift").checked = !!s.settings.shift;
    $("teamsbefore").innerHTML = s.teams.map((t) => `<div><label for="tb-${esc(t.name)}">${esc(t.name)} (pontos antes)</label><input id="tb-${esc(t.name)}" data-team="${esc(t.name)}" inputmode="numeric" value="${t.before || ""}" autocomplete="off"></div>`).join("");
  }
}

function render(s) {
  snap = s;
  $("event").textContent = s.event ? s.event.replace(/^Stock Light - /, "") : "Interlagos";
  renderTabs(s);
  renderLive(s);
  renderTable(s);
  renderMapping(s);
  $("rules").innerHTML = s.rules.map((r) => `<li>${esc(r)}</li>`).join("");
  const notes = [...s.notes];
  if (s.absent.length && s.live) notes.push(`Sem posição na prova (0 ponto agora): ${s.absent.join(", ")}.`);
  if (!s.persisted) notes.push("Sem banco de dados: travar resultado não funciona neste servidor.");
  $("notes").innerHTML = notes.map((n) => `<li>${esc(n)}</li>`).join("");
  $("xlsx").href = `/api/campeonato.xlsx?race=${s.race}`;
  renderAdmin(s);
  $("stamp").textContent = "atualizado " + new Date(s.serverTime).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo" });
}

async function load() {
  if (busy) return;
  busy = true;
  try {
    const res = await fetch("/api/campeonato" + (chosen ? `?race=${chosen}` : ""), { signal: AbortSignal.timeout(25000) });
    if (!res.ok) throw new Error("HTTP " + res.status);
    render(await res.json());
  } catch {
    $("stamp").textContent = "sem conexão";
  } finally {
    busy = false;
  }
}

async function post(path, body) {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json", "x-sync-key": key() }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "HTTP " + res.status);
  return data;
}

document.addEventListener("click", async (e) => {
  const t = e.target.closest("button");
  if (!t) return;
  if (t.dataset.race) {
    chosen = Number(t.dataset.race);
    orderRace = 0;
    load();
  } else if (t.id === "lock" || t.id === "unlock") {
    const race = snap.race;
    const lock = t.id === "lock";
    const order = $("order").value.split(/[\s,;]+/).filter(Boolean);
    if (!confirm(lock ? `Travar a P${race} com ${order.length} carros nesta ordem?` : `Destravar a P${race}?`)) return;
    $("adminmsg").textContent = "Enviando…";
    try {
      await post(lock ? "/api/campeonato/lock" : "/api/campeonato/unlock", lock ? { race, order } : { race });
      $("adminmsg").textContent = lock ? `P${race} travada.` : `P${race} destravada.`;
      chosen = null;
      orderRace = 0;
      load();
    } catch (error) {
      $("adminmsg").textContent = error.message;
    }
  } else if (t.id === "savesettings") {
    const teamsBefore = {};
    document.querySelectorAll("[data-team]").forEach((el) => { if (el.value.trim() !== "") teamsBefore[el.dataset.team] = Number(el.value.replace(",", ".")); });
    $("adminmsg").textContent = "Salvando…";
    try {
      await post("/api/campeonato/settings", { noScore: $("noscore").value.split(/[\s,;]+/).filter(Boolean), shift: $("shift").checked, teamsBefore });
      $("adminmsg").textContent = "Ajustes salvos.";
      load();
    } catch (error) {
      $("adminmsg").textContent = error.message;
    }
  }
});

load();
setInterval(() => { if (!document.hidden) load(); }, 5000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });
