import { applyImport } from "/lib/place.js";
import { migrate, nextRunSet } from "/lib/migrate.js";
import { fmt, parse, pressureDelta } from "/lib/time.js";
import { crossWeight, formatCross, formatKg, totalWeight } from "/lib/weight.js";
import { newId } from "/lib/ids.js";
import { createSync } from "/sync.js";

const PRESSURE = [["pDD", "Diant. esq."], ["pDE", "Diant. dir."], ["pTD", "Tras. esq."], ["pTE", "Tras. dir."]];
const G = [
  ["", [["jogo", "Set"], ["nVoltas", "Voltas"]]],
  ["Pneus (psi)", PRESSURE],
  ["Altura (mm)", [["aDD", "Diant. esq."], ["aDE", "Diant. dir."], ["aTD", "Tras. esq."], ["aTE", "Tras. dir."]]],
  ["Cambagem (°)", [["cDD", "Diant. esq."], ["cDE", "Diant. dir."], ["cTD", "Tras. esq."], ["cTE", "Tras. dir."]]],
  ["Convergência (mm)", [["vDD", "Diant. esq."], ["vDE", "Diant. dir."], ["vTD", "Tras. esq."], ["vTE", "Tras. dir."]]],
  ["Barra estabilizadora", [["bD", "Dianteira"], ["bT", "Traseira"]]],
  ["Amortecedores (clicks)", [["dD", "Dianteira"], ["dT", "Traseira"]]],
  ["Outros", [["asa", "Asa (°)"], ["comb", "Combustível (L)"], ["amb", "Pista / clima"]]],
];
const WEIGHT = [["wDE", "Diant. esq."], ["wDD", "Diant. dir."], ["wTE", "Tras. esq."], ["wTD", "Tras. dir."]];
const TEMPS = [["tDD", "Diant. esq."], ["tDE", "Diant. dir."], ["tTD", "Tras. esq."], ["tTE", "Tras. dir."]];
const DECIMAL = new Set(["pDD", "pDE", "pTD", "pTE", "aDD", "aDE", "aTD", "aTE", "vDD", "vDE", "vTD", "vTE", "wDE", "wDD", "wTE", "wTD", "piloto"]);
const K = [...G.flatMap((g) => g[1].map((f) => f[0])), ...WEIGHT.map((f) => f[0]), "piloto"];
const $ = (id) => document.getElementById(id);

let S = null;
let armed = 0;
let pollTimer = 0;
let busy = false;
let pendingRender = false;
let catalogNote = "";

try { S = migrate(JSON.parse(localStorage.getItem("slt1"))); } catch { S = migrate(null); }
const sync = createSync({
  getState: () => S,
  persist: writeLocal,
  onRemote: () => {
    const ae = document.activeElement;
    if (ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA") && !ae.closest("#timing")) pendingRender = true;
    else render();
  },
});
if (!S.ss.length) add(true);
save();

function writeLocal() {
  try { localStorage.setItem("slt1", JSON.stringify(S)); } catch { /* cheio ou bloqueado */ }
}
function save() {
  sync.touch();
  writeLocal();
}
function add(seed = false) {
  const p = S.ss[S.ss.length - 1];
  const s = {
    id: newId(),
    ...(seed ? { seed: true } : {}),
    name: "Saída " + (S.ss.length + 1),
    set: nextRunSet(p),
    final: {},
    notes: "",
    laps: [],
  };
  S.ss.push(s);
  S.cur = s.id;
}
const cur = () => S.ss.find((s) => s.id === S.cur);
const prevOf = (s) => S.ss[S.ss.indexOf(s) - 1];
const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

function stats(s) {
  const L = s.laps;
  if (!L.length) return null;
  const bs = [0, 1, 2].map((i) => Math.min(...L.map((l) => l.t[i])));
  const tot = L.map((l) => l.t[0] + l.t[1] + l.t[2]);
  const best = Math.min(...tot);
  return { bs, best, ideal: bs[0] + bs[1] + bs[2], avg: Math.round(tot.reduce((a, b) => a + b, 0) / tot.length), tot };
}

function fieldCell(s, prev, f) {
  const v = s.set[f[0]] || "";
  const pv = prev ? prev.set[f[0]] || "" : v;
  const mode = f[0] === "nVoltas" ? 'inputmode="numeric"' : DECIMAL.has(f[0]) ? 'inputmode="decimal"' : "";
  return `<div><label for="${f[0]}">${f[1]}</label><input id="${f[0]}" data-k="${f[0]}" value="${esc(v)}" class="${v !== pv ? "chg" : ""}" autocomplete="off" ${mode} ${prev ? `title="Saída anterior: ${esc(pv) || "vazio"}"` : ""}></div>`;
}

function calcCell(id, label, value, title) {
  return `<div><label for="${id}">${label}</label><input id="${id}" readonly tabindex="-1" class="calc" value="${esc(value)}" title="${esc(title)}"></div>`;
}

function weightHtml(s, prev) {
  const corners = WEIGHT.map((f) => fieldCell(s, prev, f)).join("");
  const piloto = fieldCell(s, prev, ["piloto", "Peso do piloto"]);
  const crossTitle = "Cross = (DD + TE) / soma dos 4 cantos × 100. 50,0% = equilibrado.";
  const totalTitle = "Soma dos 4 cantos mais o peso do piloto.";
  return `<div class="grp"><b>Peso (kg)</b><div class="fs">${corners}${calcCell("cross", "Cross", formatCross(crossWeight(s.set)), crossTitle)}</div><div class="fs" style="margin-top:8px">${piloto}${calcCell("pesoTotal", "Peso total (carro + piloto)", formatKg(totalWeight(s.set)), totalTitle)}</div></div>`;
}

function fieldsHtml(s, prev) {
  const grupos = G.map((g) => `<div class="grp">${g[0] ? `<b>${g[0]}</b>` : ""}<div class="fs">${g[1].map((f) => fieldCell(s, prev, f)).join("")}</div></div>`);
  grupos.splice(-1, 0, weightHtml(s, prev));
  return grupos.join("");
}

function finalHtml(s) {
  const pressures = PRESSURE.map((f) => {
    const v = s.final[f[0]] || "";
    const d = pressureDelta(s.set[f[0]], v);
    const title = s.set[f[0]] ? `title="Setup inicial: ${esc(s.set[f[0]])}"` : "";
    return `<div><label class="withdelta" for="f-${f[0]}"><span>${f[1]}</span><span class="delta${d.changed && d.text ? " has" : ""}" id="delta-${f[0]}">${esc(d.text)}</span></label><input id="f-${f[0]}" data-final="${f[0]}" inputmode="decimal" autocomplete="off" value="${esc(v)}" class="${d.changed ? "chg" : ""}" ${title}></div>`;
  }).join("");
  const temps = TEMPS.map((f) => {
    const v = s.final[f[0]] || "";
    return `<div><label for="${f[0]}">${f[1]}</label><input id="${f[0]}" data-temp="${f[0]}" inputmode="decimal" autocomplete="off" value="${esc(v)}"></div>`;
  }).join("");
  return `<div class="grp"><b>Pneus (psi)</b><div class="fs">${pressures}</div></div><div class="grp"><b>Temperatura (°C)</b><div class="fs">${temps}</div></div>`;
}

function metaLine(s) {
  if (!s.meta?.car) return "";
  const who = s.meta.carName ? `carro ${s.meta.car} · ${s.meta.carName}` : `carro ${s.meta.car}`;
  const range = s.meta.from === s.meta.to ? `volta ${s.meta.from}` : `voltas ${s.meta.from} a ${s.meta.to}`;
  return `<p class="sub" style="margin-left:0">Cronometragem · ${esc(who)} · ${esc(range)}.</p>`;
}

function renderCmp() {
  const c = S.ss.map((x, k) => {
    const a = stats(x);
    const b = k ? stats(S.ss[k - 1]) : null;
    let d = "–";
    if (a && b) {
      const z = a.best - b.best;
      d = `<span class="${z < 0 ? "dn" : "up"}">${z > 0 ? "+" : "−"}${fmt(Math.abs(z))}</span>`;
    }
    const ch = k ? K.filter((q) => (x.set[q] || "") !== (S.ss[k - 1].set[q] || "")).length : "–";
    return `<tr><td>${esc(x.name)}</td><td>${a ? fmt(a.best) : "–"}</td><td>${d}</td><td>${a ? fmt(a.ideal) : "–"}</td><td>${x.laps.length}</td><td>${ch}</td></tr>`;
  }).join("");
  $("cmp").innerHTML = `<table><tr><th>Saída</th><th>Melhor</th><th>Δ anterior</th><th>Ideal</th><th>Voltas</th><th>Ajustes</th></tr>${c}</table>`;
}

function render() {
  const ae = document.activeElement;
  const focusId = ae && ae.id ? ae.id : "";
  const pos = ae && typeof ae.selectionStart === "number" ? ae.selectionStart : null;
  const s = cur();
  const i = S.ss.indexOf(s);
  const prev = i > 0 ? S.ss[i - 1] : null;
  const st = stats(s);
  $("tabs").innerHTML = S.ss.map((x) => `<button class="tab" type="button" aria-pressed="${x.id === S.cur}" data-tab="${x.id}">${esc(x.name)}</button>`).join("");
  const rows = s.laps.map((l, n) => {
    const t = st.tot[n];
    const official = l.lap != null ? ` title="Volta oficial ${l.lap}"` : "";
    return `<tr><td${official}>${n + 1}</td>${l.t.map((v, j) => `<td class="${v === st.bs[j] ? "b" : ""}">${fmt(v)}</td>`).join("")}<td class="tot ${t === st.best ? "b" : ""}">${fmt(t)}</td><td><button class="x" type="button" data-del="${n}" aria-label="Apagar volta ${n + 1}">×</button></td></tr>`;
  }).join("");
  $("view").innerHTML = `<div class="card"><div class="row" style="justify-content:space-between"><input class="name" id="nm" value="${esc(s.name)}" aria-label="Nome da saída"><button class="btn g" id="rm" type="button">${armed === s.id ? "Confirmar exclusão" : "Excluir saída"}</button></div>
 ${metaLine(s)}
 <h2>Setup inicial</h2><div data-section="inicial">${prev ? `<p class="sub" style="margin-left:0">Campos em amarelo mudaram em relação à ${esc(prev.name)}.</p>` : `<p class="sub" style="margin-left:0">Acerto com que o carro sai do box.</p>`}${fieldsHtml(s, prev)}</div>
 <h2>Setup final</h2><div data-section="final"><p class="sub" style="margin-left:0">Pressão e temperatura na volta ao box. Amarelo: diferente da saída. O Δ é a chegada menos a saída.</p>${finalHtml(s)}</div>
 <label for="nt">Observações da saída</label><textarea id="nt" rows="2">${esc(s.notes)}</textarea></div>
 <h2>Voltas</h2><div class="card"><div class="lap">${[1, 2, 3].map((n) => `<div><label for="l${n}">Trecho ${n}</label><input id="l${n}" inputmode="decimal" placeholder="ex.: 21.480" autocomplete="off"></div>`).join("")}<button class="btn p" id="addl" type="button">Salvar volta</button></div>
 <p class="msg" id="msg" role="status">Formato: 21.480 ou 1:02.350. Enter salva a volta.</p>
 ${st ? `<div class="stats"><div class="stat"><span>Melhor volta</span><strong>${fmt(st.best)}</strong></div><div class="stat"><span>Volta ideal (melhores trechos)</span><strong>${fmt(st.ideal)}</strong></div><div class="stat"><span>Média</span><strong>${fmt(st.avg)}</strong></div><div class="stat"><span>Voltas</span><strong>${s.laps.length}</strong></div></div>
 <div class="wide"><table><tr><th>Volta</th><th>T1</th><th>T2</th><th>T3</th><th>Total</th><th></th></tr>${rows}</table></div><p class="sub" style="margin:8px 0 0">Roxo = melhor tempo da saída.</p>` : ""}</div>`;
  renderCmp();
  if (focusId && focusId !== "session" && focusId !== "car") {
    const el = document.getElementById(focusId);
    if (el) {
      el.focus();
      if (pos != null && el.setSelectionRange) {
        try { el.setSelectionRange(pos, pos); } catch { /* campo sem cursor */ }
      }
    }
  }
}

function addLap() {
  const v = [1, 2, 3].map((n) => parse($("l" + n).value));
  if (v.includes(null) || v.some((x) => x <= 0)) {
    $("msg").textContent = "Preencha os 3 trechos com tempos válidos (ex.: 21.480).";
    return;
  }
  cur().laps.push({ t: v });
  save();
  render();
  $("l1").focus();
}

function refreshWeightCalcs() {
  const s = cur();
  const cross = $("cross");
  const total = $("pesoTotal");
  if (cross) cross.value = formatCross(crossWeight(s.set));
  if (total) total.value = formatKg(totalWeight(s.set));
}

function refreshDelta(key) {
  const s = cur();
  const d = pressureDelta(s.set[key], s.final[key]);
  const span = $("delta-" + key);
  const input = $("f-" + key);
  if (span) {
    span.textContent = d.text;
    span.classList.toggle("has", !!(d.changed && d.text));
  }
  if (input) {
    input.classList.toggle("chg", d.changed);
    input.title = s.set[key] ? `Setup inicial: ${s.set[key]}` : "";
  }
}

document.addEventListener("click", (e) => {
  const t = e.target.closest("button");
  if (!t || t.closest("#timing")) return;
  if (t.dataset.tab) { S.cur = +t.dataset.tab; armed = 0; save(); render(); }
  else if (t.id === "new") { add(); save(); render(); }
  else if (t.id === "addl") addLap();
  else if (t.dataset.del !== undefined) {
    const lap = cur().laps[+t.dataset.del];
    if (lap?.key && !S.hiddenKeys.includes(lap.key)) S.hiddenKeys.push(lap.key);
    cur().laps.splice(+t.dataset.del, 1);
    save();
    render();
  } else if (t.id === "rm") {
    if (armed === S.cur) {
      S.ss = S.ss.filter((x) => x.id !== S.cur);
      if (!S.ss.length) add(true);
      S.cur = S.ss[0].id;
      armed = 0;
      save();
    } else armed = S.cur;
    render();
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && /^l[123]$/.test(e.target.id)) { e.preventDefault(); addLap(); }
});
document.addEventListener("input", (e) => {
  const el = e.target;
  const s = cur();
  if (!s || el.closest("#timing")) return;
  if (el.dataset.k) {
    s.set[el.dataset.k] = el.value;
    const p = prevOf(s);
    if (p) el.classList.toggle("chg", el.value !== (p.set[el.dataset.k] || ""));
    if (PRESSURE.some((f) => f[0] === el.dataset.k)) refreshDelta(el.dataset.k);
    if (DECIMAL.has(el.dataset.k) && (el.dataset.k.startsWith("w") || el.dataset.k === "piloto")) refreshWeightCalcs();
    save();
    renderCmp();
  } else if (el.dataset.final) {
    s.final[el.dataset.final] = el.value;
    refreshDelta(el.dataset.final);
    save();
  } else if (el.dataset.temp) {
    s.final[el.dataset.temp] = el.value;
    save();
  } else if (el.id === "nm") {
    s.name = el.value || s.name;
    save();
  } else if (el.id === "nt") {
    s.notes = el.value;
    save();
  }
});
document.addEventListener("change", (e) => {
  if (e.target.id === "nm") render();
});
document.addEventListener("focusout", () => {
  if (pendingRender) render();
  pendingRender = false;
});

function setStatus(text) {
  $("tstatus").textContent = [catalogNote, text].filter(Boolean).join(" ");
}

function option(value, label) {
  const o = document.createElement("option");
  o.value = value;
  o.textContent = label;
  return o;
}

function fillSessions(data) {
  const sel = $("session");
  const current = sel.value || S.follow.sessionId || "";
  sel.replaceChildren(option("", "Escolha a sessão…"));
  const liveGroup = document.createElement("optgroup");
  liveGroup.label = "Ao vivo";
  if (data.live?.length) {
    data.live.forEach((s) => liveGroup.append(option(s.id, s.live ? `${s.label} · ao vivo` : s.label)));
  } else {
    const empty = option("", "Nenhuma sessão da Stock Light no ar");
    empty.disabled = true;
    liveGroup.append(empty);
  }
  sel.append(liveGroup);
  const demoGroup = document.createElement("optgroup");
  demoGroup.label = "Demonstração";
  demoGroup.append(option(data.demo.id, data.demo.label));
  sel.append(demoGroup);
  for (const ev of data.archive || []) {
    const group = document.createElement("optgroup");
    group.label = ev.label;
    for (const s of ev.sessions) group.append(option(s.id, s.label));
    if (group.children.length) sel.append(group);
  }
  if ([...sel.options].some((o) => o.value === current)) sel.value = current;
  const upcoming = data.upcoming;
  catalogNote = "";
  if (upcoming && !upcoming.published) {
    catalogNote = `Próxima etapa no calendário Audace: ${upcoming.circuito}${upcoming.uf ? " " + upcoming.uf : ""}, ${upcoming.periodo}.`;
  }
  if (data.liveError) catalogNote = `${catalogNote} A lista ao vivo não respondeu.`.trim();
  $("replay").hidden = sel.value !== "demo:brasilia-t2";
}

async function loadCars() {
  const id = $("session").value;
  const car = $("car");
  $("replay").hidden = id !== "demo:brasilia-t2";
  if (!id) {
    car.disabled = true;
    car.replaceChildren(option("", "Escolha a sessão…"));
    return;
  }
  car.disabled = true;
  car.replaceChildren(option("", "Carregando carros…"));
  const res = await fetch("/api/session?id=" + encodeURIComponent(id));
  const data = await res.json();
  car.replaceChildren(option("", data.cars?.length ? "Escolha o carro…" : "Nenhum carro"));
  for (const c of data.cars || []) {
    const name = c.name ? `${c.number} — ${c.name}` : c.number;
    car.append(option(c.number, name));
  }
  car.disabled = !data.cars?.length;
  if (S.follow.car && [...car.options].some((o) => o.value === S.follow.car)) car.value = S.follow.car;
  if (data.error) setStatus(data.error);
}

function describe(result, placed) {
  if (result.error) return result.error;
  const bits = [];
  if (placed.added) bits.push(`Entrou ${placed.added} ${placed.added === 1 ? "volta" : "voltas"}`);
  else bits.push("Nenhuma volta nova");
  if (placed.created) bits.push(`${placed.created} ${placed.created === 1 ? "saída nova" : "saídas novas"}`);
  if (result.partial) bits.push(`Volta ${result.partial.lap} em andamento, ${result.partial.have} de 3 trechos`);
  if (result.excluded?.length) {
    const nums = result.excluded.map((e) => e.lap);
    bits.push(`Fora da tabela (box ou volta incompleta): ${nums.length > 12 ? nums.length + " voltas" : nums.join(", ")}`);
  }
  if (placed.skipped) bits.push(`${placed.skipped} ${placed.skipped === 1 ? "volta apagada não voltou" : "voltas apagadas não voltaram"}`);
  if (result.warning && !placed.added) bits.push(result.warning);
  if (result.drip && result.total) bits.push(`Simulação ${result.revealed} de ${result.total}`);
  if (result.live) bits.push("Sessão ao vivo");
  return bits.join(". ") + ".";
}

async function pull(manual) {
  const id = $("session").value;
  const car = $("car").value;
  if (!id || !car) {
    if (manual) setStatus(id ? "Escolha o carro." : "Escolha a sessão.");
    return;
  }
  if (busy) return;
  busy = true;
  S.follow.sessionId = id;
  S.follow.car = car;
  save();
  try {
    const drip = S.follow.replay && id === "demo:brasilia-t2";
    const reset = manual && drip ? "&reset=1" : "";
    const res = await fetch(`/api/laps?id=${encodeURIComponent(id)}&car=${encodeURIComponent(car)}${drip ? "&drip=1" : ""}${reset}`);
    const data = await res.json();
    if (data.error) {
      setStatus(data.error);
      $("restore").hidden = true;
      return;
    }
    const placed = applyImport(S, data);
    if (manual && (placed.added || placed.created) && placed.touched?.length) {
      S.cur = placed.touched[placed.touched.length - 1];
    }
    save();
    setStatus(describe(data, placed));
    $("restore").hidden = !placed.skipped;
    if (placed.added || placed.updated || placed.created) {
      const ae = document.activeElement;
      if (ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA") && !ae.closest("#timing")) pendingRender = true;
      else render();
    }
  } catch (error) {
    setStatus(error.message || "Falha ao ler a cronometragem.");
  } finally {
    busy = false;
  }
}

function setAuto(on) {
  S.follow.auto = on;
  $("auto").setAttribute("aria-pressed", on ? "true" : "false");
  clearInterval(pollTimer);
  pollTimer = 0;
  if (on) {
    pull(false);
    pollTimer = setInterval(() => pull(false), 4000);
  }
  save();
}

$("session").addEventListener("change", () => {
  S.follow.sessionId = $("session").value;
  S.follow.car = "";
  save();
  $("replay").hidden = $("session").value !== "demo:brasilia-t2";
  loadCars().catch((error) => setStatus(error.message));
});
$("car").addEventListener("change", () => {
  S.follow.car = $("car").value;
  save();
});
$("import").addEventListener("click", () => pull(true));
$("auto").addEventListener("click", () => setAuto(!S.follow.auto));
$("replay").addEventListener("click", () => {
  S.follow.replay = !S.follow.replay;
  $("replay").setAttribute("aria-pressed", S.follow.replay ? "true" : "false");
  save();
  if (S.follow.replay) setAuto(true);
});
$("restore").addEventListener("click", () => {
  const id = $("session").value;
  const car = $("car").value;
  if (!id || !car) return;
  const prefix = `${id}:${car}:`;
  S.hiddenKeys = S.hiddenKeys.filter((k) => !k.startsWith(prefix));
  save();
  pull(true);
});

render();
sync.start();
$("auto").setAttribute("aria-pressed", S.follow.auto ? "true" : "false");
$("replay").setAttribute("aria-pressed", S.follow.replay ? "true" : "false");

fetch("/api/catalog").then((r) => r.json()).then(async (data) => {
  fillSessions(data);
  if ($("session").value) await loadCars();
  if (catalogNote) setStatus("");
  if (S.follow.auto) setAuto(true);
}).catch((error) => setStatus(error.message || "Não foi possível carregar as sessões."));
