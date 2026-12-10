import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";

const HERE = dirname(fileURLToPath(import.meta.url));
const COLS = ["E", "F", "G", "H", "I", "J", "K", "L", "M", "N", "O", "P", "Q", "R", "S", "T", "U"];
const LOCKED_COLS = { 1: "V", 2: "W", 3: "X" };
const FIRST_EXTRA_ROW = 24;
const LAST_TEMPLATE_ROW = 28;

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const sum = (a) => a.reduce((x, y) => x + y, 0);

let templatePromise = null;
function loadTemplate() {
  if (!templatePromise) {
    templatePromise = readFile(join(HERE, "campeonato-template.xlsx.b64"), "utf8").then((b64) => Buffer.from(b64.trim(), "base64"));
  }
  return templatePromise;
}

function cellRegex(ref) {
  return new RegExp(`<c r="${ref}"([^>]*?)(?:/>|>[\\s\\S]*?</c>)`);
}

/** Troca o conteúdo de uma célula mantendo o estilo (s) e os metadados (cm). */
function setCell(xml, ref, { v, str, f, array }) {
  const re = cellRegex(ref);
  const m = re.exec(xml);
  if (!m) throw new Error("célula não encontrada na planilha-modelo: " + ref);
  const s = /\ss="(\d+)"/.exec(m[1]);
  const cm = /\scm="(\d+)"/.exec(m[1]);
  let attrs = ` r="${ref}"` + (s ? ` s="${s[1]}"` : "");
  if (str != null && f == null) attrs += ' t="inlineStr"';
  if (cm) attrs += ` cm="${cm[1]}"`;
  let inner = "";
  if (f != null) {
    inner += array ? `<f t="array" ref="${ref}">${esc(f)}</f>` : `<f>${esc(f)}</f>`;
    if (v != null) inner += `<v>${v}</v>`;
  } else if (str != null) {
    inner += `<is><t>${esc(str)}</t></is>`;
  } else if (v != null) {
    inner += `<v>${v}</v>`;
  }
  const next = inner ? `<c${attrs}>${inner}</c>` : `<c${attrs}/>`;
  return xml.replace(re, () => next);
}

function cloneRow(xml, fromRow, toRow) {
  const m = new RegExp(`<row r="${fromRow}"[\\s\\S]*?</row>`).exec(xml);
  if (!m) throw new Error("linha-modelo não encontrada");
  const re = new RegExp(`(?<![$A-Z0-9])([A-Z]{1,2})${fromRow}(?![0-9])`, "g");
  let row = m[0].replace(re, `$1${toRow}`).replace(`<row r="${fromRow}"`, `<row r="${toRow}"`);
  row = row.replace(/ ht="[^"]*"/, "").replace(/ thickBot="1"/, "").replace(/ customHeight="1"/, "");
  return row;
}

/**
 * Monta o .xlsx no formato da planilha do Alexandre (aba "Pontuacao 2026"):
 * 17a/18a/19a recebem os pontos das provas travadas; a prova ao vivo entra por POSIÇÃO CORRIDA (Z) e
 * PONTUAÇÃO TOTAL (AA); a tabela de pontos vai até o 20º. Fórmulas Y, AB, AC e AH ficam como no modelo.
 */
export async function buildChampionshipXlsx(snap) {
  const zip = await JSZip.loadAsync(await loadTemplate());
  const sheetPath = "xl/worksheets/sheet1.xml";
  let xml = await zip.file(sheetPath).async("string");

  const live = snap.live && !snap.locks?.[snap.live.race] ? snap.live : null;
  const liveRace = live ? live.race : 0;
  const liveHit = (key) => (live ? live.results.find((r) => r.key === key) : null);
  const tableCol = liveRace || 3;

  const extras = snap.rows.filter((r) => r.extra);
  let nextExtra = FIRST_EXTRA_ROW;
  const rowOf = new Map();
  for (const r of snap.rows) if (!r.extra) rowOf.set(r.key, r.sheetRow);
  for (const r of extras) {
    if (nextExtra > LAST_TEMPLATE_ROW && !new RegExp(`<row r="${nextExtra}"`).test(xml)) {
      const row = cloneRow(xml, LAST_TEMPLATE_ROW - 1, nextExtra);
      xml = xml.replace("</sheetData>", row + "</sheetData>");
    }
    rowOf.set(r.key, nextExtra);
    nextExtra += 1;
  }
  const lastRow = Math.max(LAST_TEMPLATE_ROW, nextExtra - 1);
  if (lastRow > LAST_TEMPLATE_ROW) xml = xml.replace(/<dimension ref="[^"]*"\/>/, `<dimension ref="B1:AP${lastRow}"/>`);

  const teamPts = new Map();
  for (const r of snap.rows) {
    const rowNo = rowOf.get(r.key);
    if (!rowNo) continue;
    const locked = [1, 2, 3].map((k) => (snap.locks?.[k] ? r.race[k] ?? 0 : null));
    const hit = liveHit(r.key);
    const livePts = hit ? hit.points : 0;
    const Y = sum(r.prior) + sum(r.endurance) + sum(locked.map((x) => x ?? 0));
    const AA = Y + livePts;
    const AB = r.discards;
    const AC = AA - AB;
    teamPts.set(r.key, { locked: sum(locked.map((x) => x ?? 0)), live: livePts });
    xml = setCell(xml, `B${rowNo}`, { v: r.rank });
    if (r.extra) {
      xml = setCell(xml, `C${rowNo}`, { v: /^\d+$/.test(r.number) ? r.number : null, str: /^\d+$/.test(r.number) ? null : r.number });
      xml = setCell(xml, `D${rowNo}`, { str: String(r.name).toUpperCase() });
      COLS.forEach((c, i) => { xml = setCell(xml, `${c}${rowNo}`, { v: [...r.prior, ...r.endurance][i] }); });
    }
    for (const k of [1, 2, 3]) xml = setCell(xml, `${LOCKED_COLS[k]}${rowNo}`, locked[k - 1] == null ? {} : { v: locked[k - 1] });
    xml = setCell(xml, `Y${rowNo}`, { f: `SUM(E${rowNo}:X${rowNo})`, v: Y });
    if (live) xml = setCell(xml, `Z${rowNo}`, hit ? (hit.scores ? { v: hit.position } : { str: "NP" }) : {});
    else xml = setCell(xml, `Z${rowNo}`, {});
    xml = setCell(xml, `AA${rowNo}`, { f: `IF(Z${rowNo}="",Y${rowNo},Y${rowNo}+IFERROR(INDEX($AN$3:$AP$22,Z${rowNo},${tableCol}),0))`, v: AA });
    const candidate = liveRace === 1 ? `AA${rowNo}-Y${rowNo}` : `V${rowNo}`;
    xml = setCell(xml, `AB${rowNo}`, { f: `SUM(SMALL(_xlfn.HSTACK(E${rowNo}:S${rowNo},${candidate}),{1;2}))`, v: AB, array: true });
    xml = setCell(xml, `AC${rowNo}`, { f: `AA${rowNo}-AB${rowNo}`, v: AC });
  }
  // Equipes: AG = pontos anteriores informados; AH soma as provas travadas e a prova ao vivo dos dois carros.
  for (const t of snap.teams) {
    const rowNo = t.row;
    const rows = t.cars.map((n) => rowOf.get(n)).filter(Boolean);
    const parts = rows.map((r) => `SUM(V${r}:X${r})+(AA${r}-Y${r})`).join("+");
    xml = setCell(xml, `AE${rowNo}`, { v: t.rank });
    xml = setCell(xml, `AG${rowNo}`, t.before ? { v: t.before } : {});
    xml = setCell(xml, `AH${rowNo}`, { f: `AG${rowNo}+${parts || "0"}`, v: t.total });
  }
  zip.file(sheetPath, xml);

  // O Excel recalcula tudo ao abrir; sem calcChain ele reconstrói a ordem de cálculo sozinho.
  let wb = await zip.file("xl/workbook.xml").async("string");
  wb = /<calcPr[^>]*\/>/.test(wb) ? wb.replace(/<calcPr([^>]*?)\/>/, (m, a) => (/fullCalcOnLoad/.test(a) ? m : `<calcPr${a} fullCalcOnLoad="1"/>`)) : wb.replace("</workbook>", '<calcPr fullCalcOnLoad="1"/></workbook>');
  zip.file("xl/workbook.xml", wb);
  if (zip.file("xl/calcChain.xml")) {
    zip.remove("xl/calcChain.xml");
    const ct = await zip.file("[Content_Types].xml").async("string");
    zip.file("[Content_Types].xml", ct.replace(/<Override[^>]*calcChain[^>]*\/>/, ""));
    const rels = await zip.file("xl/_rels/workbook.xml.rels").async("string");
    zip.file("xl/_rels/workbook.xml.rels", rels.replace(/<Relationship [^>]*calcChain[^>]*\/>/, ""));
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
