import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import puppeteer from "puppeteer-core";
import { createApp } from "../server/index.js";
import { createCampeonato } from "../server/campeonato.js";
import { createMemoryStore } from "../server/store.js";
import { blankState, mergeWindow, rankingFromState } from "../server/normalize.js";

const chrome = process.env.CHROME_PATH || "/usr/local/bin/google-chrome";
const fixture = JSON.parse(await readFile(new URL("../fixtures/griiip-ranks-20348.json", import.meta.url), "utf8"));
const ranked = rankingFromState(mergeWindow(blankState(), fixture));

test("página do campeonato no celular: tabela, destaque RKL, travar com a chave", { timeout: 90000 }, async () => {
  const store = createMemoryStore();
  const championship = createCampeonato({
    store,
    env: {},
    now: () => Date.parse("2026-12-11T13:00:00Z"), // sexta 10:00 BRT: modo teste (2º Treino como P1) ligado
    ranking: async (id) => ({ sessionId: id, sessionName: "1ª Corrida", started: true, finished: false, updatedAt: new Date().toISOString(), ...ranked }),
    sessions: async () => ({ event: "Stock Light - Interlagos Etapa 7", practice: { 2: { n: 2, sessionId: 20361, name: "2º Treino", start: "2026-12-11T12:45:00Z" } }, races: { 1: { sessionId: 20370, start: "2026-12-12T17:08:00Z" }, 2: { sessionId: 20376, start: "2026-12-13T16:58:00Z" }, 3: { sessionId: 20377, start: "2026-12-13T17:38:00Z" } } }),
  });
  const server = createApp({ store, syncKey: () => "k-teste", championship });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const errors = [];
  try {
    const page = await browser.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("dialog", (d) => d.accept());
    await page.setViewport({ width: 390, height: 800, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await page.goto(`http://127.0.0.1:${port}/campeonato`, { waitUntil: "networkidle0", timeout: 40000 });
    await page.waitForSelector("#table tr.rkl");
    assert.equal(await page.$eval("#admin", (el) => el.hidden), true, "sem a chave o painel de travar fica escondido");
    const rows = await page.$$eval("#table tr", (trs) => trs.length - 1);
    assert.equal(rows, 22); // 21 da planilha + C. SG (#28)
    const rkl = await page.$$eval("#table tr.rkl", (trs) => trs.map((tr) => tr.dataset.n).sort());
    assert.deepEqual(rkl, ["14", "17", "28", "63", "98"]);
    assert.equal(await page.$eval("#teste", (el) => !el.hidden && /MODO TESTE/.test(el.textContent) && /2º Treino/.test(el.textContent)), true, "banner de teste");
    assert.match(await page.$eval("#live", (el) => el.textContent), /P1 ao vivo · 14 carros/);
    assert.equal(await page.$("#teams"), null, "sem tabela de equipes");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 1, "a página não rola de lado (só a tabela): " + overflow);
    await page.screenshot({ path: "/tmp/campeonato-mobile.png", fullPage: true });

    await page.goto(`http://127.0.0.1:${port}/campeonato?k=k-teste`, { waitUntil: "networkidle0" });
    assert.equal(page.url().includes("k="), false, "a chave sai do endereço");
    await page.waitForSelector("#admin:not([hidden])");
    assert.match(await page.$eval("#order", (el) => el.value), /^33, 15, 116/);
    await page.click("#lock");
    await page.waitForFunction(() => document.querySelector("#adminmsg").textContent === "P1 travada.");
    await page.waitForFunction(() => document.querySelector("[data-race='1']").textContent.includes("travada"));
    await page.waitForFunction(() => document.querySelector("[data-race='2'][aria-pressed='true']"));
    assert.equal((await store.getChamp("testlocks"))[1].results.length, 14, "no teste a trava vai para a área de teste");
    assert.equal(await store.getChamp("locks"), null, "nada na trava real");
    assert.match(await page.$eval("#testinfo", (el) => el.textContent), /Teste LIGADO/);
    await page.screenshot({ path: "/tmp/campeonato-admin.png", fullPage: true });
    assert.equal(await page.$eval("#xlsx", (a) => a.getAttribute("href")), "/api/campeonato.xlsx?race=2");
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.close();
  }
});
