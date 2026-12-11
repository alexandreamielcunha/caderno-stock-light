import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import JSZip from "jszip";
import { createApp } from "../server/index.js";
import { createCampeonato } from "../server/campeonato.js";
import { createMemoryStore } from "../server/store.js";
import { blankState, mergeWindow, rankingFromState } from "../server/normalize.js";

const fixture = JSON.parse(await readFile(new URL("../fixtures/griiip-ranks-20348.json", import.meta.url), "utf8"));
const ranked = rankingFromState(mergeWindow(blankState(), fixture));
const KEY = "chave-de-teste";

async function boot(extra = {}, opts = {}) {
  const store = createMemoryStore();
  const asked = [];
  const championship = createCampeonato({
    store,
    env: opts.env || { CAMPEONATO_TESTE: "off" },
    now: opts.now,
    ranking: async (id) => {
      asked.push(id);
      return { sessionId: id, sessionName: "1ª Corrida", started: true, finished: false, updatedAt: new Date().toISOString(), ...ranked, ...extra };
    },
    sessions: async () => ({ event: "Stock Light - Interlagos Etapa 7", practice: opts.practice === false ? {} : { 2: { n: 2, sessionId: 20361, name: "2º Treino", start: "2026-12-11T12:45:00Z" }, 3: { n: 3, sessionId: 20362, name: "3º Treino - Grupo Único", start: "2026-12-11T16:10:00Z" } }, races: { 1: { race: 1, sessionId: 20370, name: "1ª Corrida / 7ª Etapa", start: "2026-12-12T17:08:00Z" }, 2: { race: 2, sessionId: 20376, name: "2ª Corrida", start: "2026-12-13T16:58:00Z" }, 3: { race: 3, sessionId: 20377, name: "3ª Corrida", start: "2026-12-13T17:38:00Z" } } }),
  });
  const server = createApp({ store, syncKey: () => KEY, championship });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async (path) => (await fetch(base + path)).json();
  const post = (path, body, key = KEY) => fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...(key === null ? {} : { "x-sync-key": key }) }, body: JSON.stringify(body) });
  return { server, store, base, get, post, asked, close: () => server.close() };
}

test("tabela ao vivo é pública e usa a ordem da cronometragem", async () => {
  const t = await boot({ lapsReliable: false });
  try {
    const snap = await t.get("/api/campeonato");
    assert.equal(snap.race, 1);
    assert.deepEqual(t.asked, [20370]);
    assert.equal(snap.live.cars, 14);
    assert.equal(snap.sources[1], "ao vivo");
    const tieri = snap.rows.find((r) => r.number === "33");
    assert.equal(tieri.race[1], 30);
    assert.equal(tieri.total, 252 + 30);
    assert.equal(tieri.rkl, false);
    assert.equal(snap.rows.find((r) => r.number === "63").rkl, true);
    assert.equal(snap.rows.find((r) => r.key === "x:28").extra, true);
    assert.equal(snap.rows.find((r) => r.number === "7").race[1], 9); // Koenigkan é o #1 na cronometragem, 12º na ordem
    assert.ok(snap.notes.some((n) => n.includes("Fora da planilha")));
    assert.ok(snap.notes.some((n) => n.includes("75%")), "aviso de voltas incompletas");
    assert.equal(snap.rows.some((r) => "prior" in r), false);
    assert.equal(snap.teams, undefined, "sem pontuação por equipe");
  } finally {
    t.close();
  }
});

test("travar exige a chave; trava, persiste, impede repetir e destrava", async () => {
  const t = await boot();
  try {
    assert.equal((await t.post("/api/campeonato/lock", { race: 1 }, null)).status, 401);
    assert.equal((await t.post("/api/campeonato/lock", { race: 1 }, "errada")).status, 401);
    assert.equal((await t.post("/api/campeonato/lock", { race: 9 })).status, 400);
    const ok = await t.post("/api/campeonato/lock", { race: 1 });
    assert.equal(ok.status, 200);
    assert.equal((await t.post("/api/campeonato/lock", { race: 1 })).status, 409);
    const saved = await t.store.getChamp("locks");
    assert.equal(saved[1].results.length, 14);
    assert.equal(saved[1].results.find((r) => r.number === "33").points, 30);
    // Sem pedir a prova, a tela passa para a próxima não travada (P2) e a P1 entra como travada.
    const snap = await t.get("/api/campeonato");
    assert.equal(snap.race, 2);
    assert.equal(snap.sources[1], "travada");
    assert.equal(snap.sources[2], "ao vivo");
    assert.equal(snap.sessions[0].locked, true);
    const tieri = snap.rows.find((r) => r.number === "33");
    assert.deepEqual([tieri.race[1], tieri.race[2], tieri.roundPts], [30, 30, 60]);
    assert.equal((await t.post("/api/campeonato/unlock", { race: 1 })).status, 200);
    assert.equal((await t.post("/api/campeonato/unlock", { race: 1 })).status, 404);
    assert.equal((await t.get("/api/campeonato")).race, 1);
  } finally {
    t.close();
  }
});

test("ordem manual (punições) vale no lugar da ao vivo e não aceita número repetido", async () => {
  const t = await boot();
  try {
    assert.equal((await t.post("/api/campeonato/lock", { race: 3, order: ["63", "33", "63"] })).status, 400);
    const ok = await t.post("/api/campeonato/lock", { race: 3, order: ["63", "33", "17", "98"] });
    assert.equal(ok.status, 200);
    const snap = await t.get("/api/campeonato?race=3");
    const tro = snap.rows.find((r) => r.number === "63");
    assert.equal(tro.race[3], 24);
    assert.equal(snap.rows.find((r) => r.number === "98").race[3], 17);
    assert.equal(snap.sessions[2].lockSource, "ordem manual");
    assert.equal(snap.live, null);
  } finally {
    t.close();
  }
});

test("configurações: só com chave; não pontuam", async () => {
  const t = await boot();
  try {
    assert.equal((await t.post("/api/campeonato/settings", { noScore: ["28"] }, "errada")).status, 401);
    assert.equal((await t.post("/api/campeonato/settings", { noScore: ["a b"] })).status, 400);
    assert.equal((await t.post("/api/campeonato/settings", { noScore: ["28"] })).status, 200);
    const snap = await t.get("/api/campeonato");
    assert.equal(snap.rows.find((r) => r.key === "x:28").race[1], 0);
  } finally {
    t.close();
  }
});

test("sem SYNC_KEY travar é recusado (503) e a tela segue pública", async () => {
  const store = createMemoryStore();
  const championship = createCampeonato({ store, ranking: async () => ({ cars: [], started: false }), sessions: async () => ({ event: "", races: {} }) });
  const server = createApp({ store, syncKey: () => "", championship });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(base + "/api/campeonato/lock", { method: "POST", body: "{}" });
    assert.equal(res.status, 503);
    assert.equal((await fetch(base + "/api/campeonato")).status, 200);
    assert.equal((await fetch(base + "/campeonato")).status, 200);
  } finally {
    server.close();
  }
});

test("exporta .xlsx no formato da planilha: P1 travada em 17a, P2 ao vivo em POSIÇÃO CORRIDA", async () => {
  const t = await boot();
  try {
    assert.equal((await t.post("/api/campeonato/lock", { race: 1 })).status, 200);
    const res = await fetch(t.base + "/api/campeonato.xlsx");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /spreadsheetml/);
    const zip = await JSZip.loadAsync(Buffer.from(await res.arrayBuffer()));
    const xml = await zip.file("xl/worksheets/sheet1.xml").async("string");
    const cell = (ref) => new RegExp(`<c r="${ref}"[^>]*?(?:/>|>[\\s\\S]*?</c>)`).exec(xml)?.[0] || "";
    // Tieri está na linha 7 da planilha: P1 = 30 em V, P2 ao vivo = 1º em Z
    assert.match(cell("V7"), /<v>30<\/v>/);
    assert.match(cell("Z7"), /<v>1<\/v>/);
    assert.match(cell("AA7"), /INDEX\(\$AN\$3:\$AP\$22,Z7,2\)/);
    assert.match(cell("AA7"), /<v>312<\/v>/); // 252 + 30 + 30
    assert.match(cell("AB7"), /t="array"[^>]*>.*HSTACK\(E7:S7,V7\)/);
    // Colunas de equipes AE:AH iguais às da planilha original
    const orig = await JSZip.loadAsync(Buffer.from((await readFile(new URL("../server/campeonato-template.xlsx.b64", import.meta.url), "utf8")).trim(), "base64"));
    const oxml = await orig.file("xl/worksheets/sheet1.xml").async("string");
    const teamCells = (s) => (s.match(/<c r="A[D-L]\d+"[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) || []).join("\n");
    assert.ok(teamCells(oxml).length > 0);
    assert.equal(teamCells(xml), teamCells(oxml));
    // Convidado fora da planilha entra na primeira linha livre (24) com zeros antes da etapa
    assert.match(cell("C24"), /<v>28<\/v>/);
    assert.match(cell("D24"), /C\. SG/);
    assert.match(cell("E24"), /<v>0<\/v>/);
    assert.equal(zip.file("xl/calcChain.xml"), null);
    assert.match(await zip.file("xl/workbook.xml").async("string"), /fullCalcOnLoad="1"/);
  } finally {
    t.close();
  }
});

test("prova que ainda não largou não gera pontos nem deixa travar sem ordem", async () => {
  const t = await boot({ started: false });
  try {
    const snap = await t.get("/api/campeonato?race=1");
    assert.equal(snap.live, null);
    assert.ok(snap.notes.some((n) => n.includes("ainda não largou")));
    assert.equal(snap.rows.find((r) => r.number === "33").roundPts, 0);
    assert.equal((await t.post("/api/campeonato/lock", { race: 1 })).status, 400);
  } finally {
    t.close();
  }
});

const TL = { env: {}, now: () => Date.parse("2026-12-11T13:00:00Z") }; // 10:00 BRT de sexta, durante o TL2

test("modo teste: o 2º Treino vale como P1, com banner, sem tocar na prova real", async () => {
  const t = await boot({ lapsReliable: true }, TL);
  try {
    const snap = await t.get("/api/campeonato");
    assert.equal(snap.race, 1);
    assert.deepEqual(t.asked, [20361], "lê o treino, não a corrida real 20370");
    assert.equal(snap.test.on, true);
    assert.equal(snap.test.sessionName, "2º Treino");
    assert.equal(snap.live.test, true);
    assert.equal(snap.sessions[0].test, true);
    assert.equal(snap.rows.find((r) => r.number === "33").race[1], 30);
    assert.ok(snap.notes.some((n) => n.includes("TESTE")));
    assert.equal(snap.rkl.join(), "17,98,63,14,28");
    // P2 continua lendo a prova real
    t.asked.length = 0;
    await t.get("/api/campeonato?race=2");
    assert.deepEqual(t.asked, [20376]);
    const xl = await fetch(t.base + "/api/campeonato.xlsx");
    assert.match(xl.headers.get("content-disposition"), /TESTE-campeonato/);
  } finally {
    t.close();
  }
});

test("modo teste: travar grava só na área de teste e desligar zera tudo", async () => {
  const t = await boot({}, TL);
  try {
    const lock = await (await t.post("/api/campeonato/lock", { race: 1 })).json();
    assert.equal(lock.test, true);
    assert.equal(await t.store.getChamp("locks"), null, "nada na trava real");
    assert.ok((await t.store.getChamp("testlocks"))[1]);
    let snap = await t.get("/api/campeonato");
    assert.equal(snap.sessions[0].locked, true);
    assert.match(snap.sessions[0].lockSource, /TESTE/);
    assert.equal(snap.test.locked, true);
    assert.equal(snap.rows.find((r) => r.number === "33").race[1], 30);
    assert.equal((await t.post("/api/campeonato/test", { on: false }, "errada")).status, 401);
    assert.equal((await t.post("/api/campeonato/test", { on: false })).status, 200);
    assert.deepEqual(await t.store.getChamp("testlocks"), {});
    snap = await t.get("/api/campeonato");
    assert.equal(snap.test.on, false);
    assert.equal(snap.sessions[0].locked, false);
    assert.deepEqual(t.asked.slice(-1), [20370], "volta à prova real");
    assert.equal(snap.live.test, false);
    // religar pelo painel
    assert.equal((await t.post("/api/campeonato/test", { on: true, sessionId: 20362 })).status, 200);
    snap = await t.get("/api/campeonato");
    assert.equal(snap.test.on, true);
    assert.equal(snap.test.sessionId, 20362);
    assert.equal((await t.post("/api/campeonato/test", { sessionId: "abc" })).status, 400);
  } finally {
    t.close();
  }
});

test("modo teste: desliga sozinho antes da P1 real e pela variável CAMPEONATO_TESTE=off", async () => {
  const cedo = await boot({}, { env: {}, now: () => Date.parse("2026-12-12T15:00:00Z") }); // 12:00 BRT, ainda dentro do prazo
  try {
    assert.equal((await cedo.get("/api/campeonato")).test.on, true);
  } finally {
    cedo.close();
  }
  const tarde = await boot({}, { env: {}, now: () => Date.parse("2026-12-12T16:35:00Z") }); // 13:35 BRT, fora do prazo
  try {
    const snap = await tarde.get("/api/campeonato");
    assert.equal(snap.test.on, false);
    assert.match(snap.test.why, /prazo/);
    assert.deepEqual(tarde.asked, [20370]);
    assert.equal((await tarde.post("/api/campeonato/test", { on: true })).status, 200);
    assert.equal((await tarde.get("/api/campeonato")).test.on, false, "religar não passa do prazo");
  } finally {
    tarde.close();
  }
  const off = await boot({}, { env: { CAMPEONATO_TESTE: "off" }, now: TL.now });
  try {
    assert.equal((await off.get("/api/campeonato")).test.on, false);
    assert.deepEqual(off.asked, [20370]);
  } finally {
    off.close();
  }
  const semTreino = await boot({}, { env: {}, now: TL.now, practice: false });
  try {
    const snap = await semTreino.get("/api/campeonato");
    assert.equal(snap.test.on, false);
    assert.deepEqual(semTreino.asked, [20370]);
  } finally {
    semTreino.close();
  }
});

test("modo teste: não liga se a P1 real já está travada", async () => {
  const t = await boot({}, { env: { CAMPEONATO_TESTE: "off" } });
  try {
    assert.equal((await t.post("/api/campeonato/lock", { race: 1 })).status, 200);
    const t2env = await t.post("/api/campeonato/test", { on: true });
    assert.equal(t2env.status, 409);
  } finally {
    t.close();
  }
});
