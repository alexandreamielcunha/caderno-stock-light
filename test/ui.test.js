import assert from "node:assert/strict";
import test from "node:test";
import puppeteer from "puppeteer-core";
import { createApp } from "../server/index.js";

const chrome = process.env.CHROME_PATH || "/usr/local/bin/google-chrome";

async function lapCount(page) {
  return page.evaluate(() => {
    const rows = [...document.querySelectorAll("#cmp tbody tr, #cmp tr")].filter((tr) => tr.children.length >= 5 && tr.querySelector("td"));
    return rows.reduce((n, tr) => n + Number(tr.children[4].textContent), 0);
  });
}

test("caderno no navegador: setup, delta, importação e volta manual", { timeout: 90000 }, async () => {
  const server = createApp();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const browser = await puppeteer.launch({
    executablePath: chrome,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const errors = [];
  try {
    const page = await browser.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (msg) => {
      if (msg.type() === "error" && !/Failed to load resource/i.test(msg.text())) errors.push(msg.text());
    });
    page.on("response", (res) => {
      if (res.status() >= 400 && !res.url().endsWith("/favicon.ico")) errors.push(`${res.status()} ${res.url()}`);
    });
    await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "domcontentloaded" });
    await page.evaluate(() => {
      localStorage.setItem("slt1", JSON.stringify({
        ss: [{ id: 1, name: "Saída 1", set: { pDD: "18,5", aD: "70", vD: "2", vT: "3" }, notes: "manhã", laps: [] }],
        cur: 1,
      }));
    });
    await page.reload({ waitUntil: "networkidle0", timeout: 40000 });
    await page.waitForSelector("#pDD");
    assert.equal(await page.$eval("#pDD", (el) => el.value), "18,5");
    assert.equal(await page.$eval("#aDD", (el) => el.value), "70");
    assert.equal(await page.$eval("#aDE", (el) => el.value), "70");
    assert.equal(await page.$("#aD"), null);
    assert.equal(await page.$("#aT"), null);
    const altura = await page.$eval("[data-section=inicial]", (el) => {
      const b = [...el.querySelectorAll(".grp b")].find((x) => x.textContent.includes("Altura"));
      return b ? b.parentElement.innerText : "";
    });
    assert.match(altura, /Diant\. esq\./);
    assert.match(altura, /Diant\. dir\./);
    assert.match(altura, /Tras\. esq\./);
    assert.match(altura, /Tras\. dir\./);
    assert.equal(await page.$eval("#vDD", (el) => el.value), "2");
    assert.equal(await page.$eval("#vDE", (el) => el.value), "2");
    assert.equal(await page.$eval("#vTD", (el) => el.value), "3");
    assert.equal(await page.$eval("#vTE", (el) => el.value), "3");
    assert.equal(await page.$("#vD"), null);
    assert.equal(await page.$eval("#cross", (el) => el.value), "–");
    assert.equal(await page.$eval("#pesoTotal", (el) => el.value), "–");
    assert.equal(await page.$eval("#cross", (el) => el.readOnly), true);
    assert.equal(await page.$eval("#pesoTotal", (el) => el.readOnly), true);
    for (const [id, v] of [["#wDE", "240"], ["#wDD", "270"], ["#wTE", "250"], ["#wTD", "240"]]) {
      await page.click(id, { clickCount: 3 });
      await page.type(id, v);
    }
    await page.waitForFunction(() => document.querySelector("#cross").value === "52,0%");
    await page.click("#piloto", { clickCount: 3 });
    await page.type("#piloto", "75");
    await page.waitForFunction(() => document.querySelector("#pesoTotal").value === "1075");
    assert.equal(await page.$eval("#nt", (el) => el.value), "manhã");
    assert.equal(await page.$eval("[data-section=inicial]", (el) => el.textContent.includes("Temperatura")), false);
    assert.match(await page.$eval("[data-section=final]", (el) => el.textContent), /Temperatura \(°C\)/);
    assert.equal(await page.$eval("#f-pDD", (el) => el.value), "");
    const inicial = await page.$eval("[data-section=inicial]", (el) => el.innerHTML);
    assert.match(inicial, />Set</);
    assert.match(inicial, />Voltas</);
    assert.ok(inicial.indexOf(">Set<") < inicial.indexOf("Pneus (psi)"), "Set e Voltas devem vir antes dos pneus");
    assert.equal(await page.$eval("#jogo", (el) => el.value), "");
    assert.equal(await page.$eval("#nVoltas", (el) => el.value), "");
    await page.type("#jogo", "S3");
    await page.type("#nVoltas", "4");

    await page.click("#f-pDD", { clickCount: 3 });
    await page.type("#f-pDD", "20");
    await page.waitForFunction(() => document.querySelector("#delta-pDD").textContent === "Δ +1,5");
    assert.equal(await page.$eval("#f-pDD", (el) => el.classList.contains("chg")), true);
    await page.screenshot({ path: "/tmp/caderno-desktop.png", fullPage: true });

    await page.click("#new");
    await page.waitForFunction(() => document.querySelector("#nm").value === "Saída 2" && document.querySelector("#pDD").value === "18,5" && document.querySelector("#f-pDD").value === "");
    assert.equal(await page.$eval("#pDD", (el) => el.classList.contains("chg")), false);
    assert.equal(await page.$eval("#jogo", (el) => el.value), "S3");
    assert.equal(await page.$eval("#nVoltas", (el) => el.value), "4");
    assert.equal(await page.$eval("#jogo", (el) => el.classList.contains("chg")), false);
    assert.equal(await page.$eval("#nVoltas", (el) => el.classList.contains("chg")), false);
    assert.equal(await page.$eval("#tDD", (el) => el.value), "");
    await page.click("#pDD", { clickCount: 3 });
    await page.type("#pDD", "19");
    await page.waitForFunction(() => {
      const row = [...document.querySelectorAll("#cmp tr")][2];
      return document.querySelector("#pDD").classList.contains("chg") && row?.children[5]?.textContent === "1";
    });

    await page.select("#session", "demo:brasilia-t2");
    await page.waitForFunction(() => [...document.querySelectorAll("#car option")].some((o) => o.value === "7"));
    await page.select("#car", "7");
    await page.click("#import");
    await page.waitForFunction(() => document.querySelectorAll(".tab").length >= 2 && document.querySelector("#view table"));
    const imported = await lapCount(page);
    assert.ok(imported >= 8, `voltas importadas: ${imported}`);
    assert.equal(await page.$eval("#view td.b", (el) => getComputedStyle(el).color), "rgb(106, 43, 209)");
    await page.click("#import");
    await page.waitForFunction(() => document.querySelector("#tstatus").textContent.includes("Nenhuma volta nova"));
    assert.equal(await lapCount(page), imported);

    await page.type("#l1", "21.000");
    await page.type("#l2", "22.000");
    await page.type("#l3", "23.000");
    await page.click("#addl");
    await page.waitForFunction((n) => {
      const rows = [...document.querySelectorAll("#cmp tr")].filter((tr) => tr.querySelector("td"));
      const total = rows.reduce((sum, tr) => sum + Number(tr.children[4].textContent), 0);
      return total === n + 1;
    }, {}, imported);
    assert.match(await page.$eval("#view", (el) => el.textContent), /1:06.000/);
    const marks = await page.evaluate(() => [...document.querySelectorAll("#view table tr")].slice(1).map((tr) => [...tr.children].slice(1, 5).map((td) => ({
      t: td.textContent,
      b: td.classList.contains("b"),
    }))));
    for (let col = 0; col < 4; col++) {
      const nums = marks.map((row) => {
        const text = row[col].t;
        const m = text.match(/^(?:(\d+):)?(\d+\.\d+)$/);
        return m ? ((+m[1] || 0) * 60 + +m[2]) * 1000 : null;
      });
      const best = Math.min(...nums);
      marks.forEach((row, i) => {
        assert.equal(row[col].b, Math.abs(nums[i] - best) < 0.5, `coluna ${col} linha ${i} ${row[col].t}`);
      });
    }

    await page.click("[data-del='0']");
    await page.waitForFunction((n) => {
      const rows = [...document.querySelectorAll("#cmp tr")].filter((tr) => tr.querySelector("td"));
      return rows.reduce((sum, tr) => sum + Number(tr.children[4].textContent), 0) === n;
    }, {}, imported);
    await page.click("#import");
    await page.waitForFunction(() => !document.querySelector("#restore").hidden);
    assert.equal(await lapCount(page), imported);

    const phone = await browser.newPage();
    await phone.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
    await phone.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle0", timeout: 40000 });
    await phone.waitForSelector("#timing");
    await phone.screenshot({ path: "/tmp/caderno-mobile.png", fullPage: true });
    const overflow = await phone.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2);
    assert.equal(overflow, false);

    const relevant = errors.filter((line) => !/favicon/i.test(line));
    assert.deepEqual(relevant, []);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
