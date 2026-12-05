import { parse } from "../lib/time.js";

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cur = "";
  let quoted = false;
  const s = String(text).replace(/^\uFEFF/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else quoted = false;
      } else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cur);
      cur = "";
    } else if (c === "\n") {
      row.push(cur);
      rows.push(row);
      row = [];
      cur = "";
    } else if (c !== "\r") cur += c;
  }
  if (cur.length || row.length) {
    row.push(cur);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => String(cell).trim() !== ""));
}

function driverOf(line) {
  const parts = String(line).trim().split(/\s+-\s+/);
  if (!/^\d+$/.test(parts[0] || "")) return null;
  return {
    number: parts[0],
    name: parts[1] || "",
    klass: parts.slice(2).join(" - "),
    laps: [],
  };
}

/** Lê o CSV "Volta a Volta" da Audace. S1 Tm, S2 Tm e S3 Tm são os três trechos. */
export function parseAudace(text) {
  const rows = parseCsv(text);
  let cols = null;
  const cars = [];
  let current = null;
  for (const row of rows) {
    if (!cols && row.some((c) => c.trim() === "Lap Tm") && row.some((c) => c.trim() === "S1 Tm")) {
      cols = {};
      row.forEach((c, i) => {
        cols[c.trim()] = i;
      });
      continue;
    }
    const header = driverOf(row.length === 1 ? row[0] : "");
    if (header) {
      current = header;
      cars.push(current);
      continue;
    }
    if (!cols || !current) continue;
    const lap = Number(row[cols.Lap]);
    if (!Number.isFinite(lap) || lap <= 0) continue;
    const cell = (name) => (cols[name] == null ? "" : row[cols[name]] ?? "");
    current.laps.push({
      lap,
      lapTime: parse(cell("Lap Tm")),
      t: [parse(cell("S1 Tm")), parse(cell("S2 Tm")), parse(cell("S3 Tm"))],
    });
  }
  if (!cols) {
    const error = new Error("CSV sem as colunas Lap Tm e S1 Tm");
    error.code = "CSV";
    throw error;
  }
  return { cars };
}
