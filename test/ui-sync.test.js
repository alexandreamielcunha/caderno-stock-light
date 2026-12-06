import assert from "node:assert/strict";
import test from "node:test";
import puppeteer from "puppeteer-core";
import { createApp } from "../server/index.js";
import { createMemoryStore } from "../server/store.js";

const chrome = process.env.CHROME_PATH || "/usr/local/bin/google-chrome";

test("dois aparelhos no navegador sincronizam saída, exclusão e chave", { timeout: 90000 }, async () => {
  const store = createMemoryStore();
  const server = createApp({ store, syncKey: () => "chave-ui" });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const open = async (url) => {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#jogo");
    return page;
  };
  const text = (page) => page.$eval("#sync", (el) => el.textContent);
  const kick = (page) => page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const tabs = (page) => page.$$eval(".tab", (els) => els.length);
  try {
    const sem = await open(base + "/");
    assert.equal(await text(sem), "não sincronizado");

    const a = await open(base + "/?k=chave-ui");
    assert.equal(new URL(a.url()).search, "");
    assert.equal(await a.evaluate(() => localStorage.getItem("slt1key")), "chave-ui");
    await a.waitForFunction(() => document.querySelector("#sync").textContent === "Sincronizado");
    await a.type("#jogo", "S3");
    await a.type("#nVoltas", "5");
    await a.waitForFunction(() => document.querySelector("#sync").textContent === "Sincronizado");
    await new Promise((r) => setTimeout(r, 2500));
    const rows = (await store.changes(0)).records.filter((r) => !r.deleted && r.kind === "run");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].data.set.jogo, "S3");

    const b = await open(base + "/?k=chave-ui");
    await b.waitForFunction(() => document.querySelector("#jogo").value === "S3", { timeout: 20000 });
    assert.equal(await b.$eval("#nVoltas", (el) => el.value), "5");
    assert.equal(await tabs(b), 1);

    await a.click("#new");
    await a.waitForFunction(() => document.querySelectorAll(".tab").length === 2);
    await new Promise((r) => setTimeout(r, 2500));
    await kick(b);
    await b.waitForFunction(() => document.querySelectorAll(".tab").length === 2, { timeout: 20000 });

    await b.click("#rm");
    await b.click("#rm");
    await b.waitForFunction(() => document.querySelectorAll(".tab").length === 1);
    await new Promise((r) => setTimeout(r, 2500));
    await kick(a);
    await a.waitForFunction(() => document.querySelectorAll(".tab").length === 1, { timeout: 20000 });
    assert.equal((await store.changes(0)).records.filter((r) => r.deleted).length, 1);

    const errada = await open(base + "/?k=errada");
    await errada.waitForFunction(() => document.querySelector("#sync").textContent === "Chave inválida");
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
