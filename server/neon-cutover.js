import { ensureAppSchema } from "./store.js";

export const CUTOVER_TABLE = "caderno_neon_cutover";
const CUTOVER_LOCK = 872314001;
const MARKER_ID = 1;

export function redactSecrets(message, urls = []) {
  let text = String(message || "");
  for (const url of urls) {
    if (url) text = text.split(url).join("[redacted]");
  }
  return text.replace(/postgres(?:ql)?:\/\/[^\s]+/gi, "[redacted]");
}

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

async function withClient(db, fn) {
  if (db && typeof db.connect === "function") {
    const client = await db.connect();
    try {
      return await fn(client);
    } finally {
      client.release();
    }
  }
  return fn(db);
}

async function listTables(client) {
  const { rows } = await client.query(
    `SELECT c.relname AS name
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r'
     ORDER BY c.relname`,
  );
  return rows.map((row) => row.name).filter((name) => name !== CUTOVER_TABLE);
}

async function listSequences(client) {
  const { rows } = await client.query(
    `SELECT c.relname AS name
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'S'
     ORDER BY c.relname`,
  );
  return rows.map((row) => row.name);
}

async function tableColumns(client, table) {
  const { rows } = await client.query(
    `SELECT a.attname AS name,
            pg_catalog.format_type(a.atttypid, a.atttypmod) AS typ,
            a.attnotnull AS notnull
     FROM pg_attribute a
     WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
     ORDER BY a.attnum`,
    [table],
  );
  return rows;
}

async function primaryKey(client, table) {
  const { rows } = await client.query(
    `SELECT a.attname AS name
     FROM pg_index i
     JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
     WHERE i.indrelid = $1::regclass AND i.indisprimary
     ORDER BY array_position(i.indkey, a.attnum)`,
    [table],
  );
  return rows.map((row) => row.name);
}

async function ensureDestTable(dest, table, columns, pk) {
  const exists = await dest.query(`SELECT to_regclass($1) AS oid`, [`public.${table}`]);
  if (exists.rows[0] && exists.rows[0].oid) return;
  const defs = columns.map((col) => `${quoteIdent(col.name)} ${col.typ}${col.notnull ? " NOT NULL" : ""}`);
  if (pk.length) defs.push(`PRIMARY KEY (${pk.map(quoteIdent).join(", ")})`);
  await dest.query(`CREATE TABLE ${quoteIdent(table)} (${defs.join(", ")})`);
}

function canonical(value) {
  if (value == null) return null;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (typeof Buffer !== "undefined" && Buffer.isBuffer(value)) return value.toString("base64");
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = canonical(value[key]);
    return out;
  }
  return value;
}

function canonicalTimestamp(value) {
  if (value == null) return null;
  if (typeof value === "string") {
    const trimmed = value.trim().replace(" ", "T").replace(/\+00(?::?00)?$/, "Z").replace(/\+00:00$/, "Z");
    const match = trimmed.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z)?$/);
    if (match) return `${match[1]}.${(match[2] || "").padEnd(6, "0").slice(0, 6)}Z`;
    return trimmed;
  }
  if (value instanceof Date) return `${value.toISOString().replace("Z", "")}000Z`.replace(/\.(\d{3})000Z$/, ".$1000Z");
  return String(value);
}

function canonicalCell(value, typ) {
  if (value == null) return null;
  if (typ === "bigint" || typ === "integer" || typ === "smallint") return String(value);
  if (typ && typ.startsWith("timestamp")) return canonicalTimestamp(value);
  if (typ === "jsonb" || typ === "json") {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return canonical(parsed);
  }
  if (typ === "boolean") return !!value;
  return canonical(value);
}

function canonicalRow(row, columns) {
  const out = {};
  for (const col of columns) out[col.name] = canonicalCell(row[col.name], col.typ);
  return out;
}

function rowSortKey(row, columns, pk) {
  const names = pk.length ? pk : columns.map((col) => col.name);
  const byName = Object.fromEntries(columns.map((col) => [col.name, col]));
  return JSON.stringify(names.map((name) => canonicalCell(row[name], byName[name] && byName[name].typ)));
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Compara conteúdos sem depender da ordem física nem da collation do servidor. */
export function tableContentsEqual(leftRows, rightRows, columns, pk = []) {
  if (leftRows.length !== rightRows.length) return false;
  const left = leftRows.map((row) => canonicalRow(row, columns)).sort((a, b) => compareText(rowSortKey(a, columns, pk), rowSortKey(b, columns, pk)));
  const right = rightRows.map((row) => canonicalRow(row, columns)).sort((a, b) => compareText(rowSortKey(a, columns, pk), rowSortKey(b, columns, pk)));
  return JSON.stringify(left) === JSON.stringify(right);
}

function isTimestamp(typ) {
  return typ === "timestamp with time zone" || typ === "timestamp without time zone" || (typ && typ.startsWith("timestamp"));
}

function selectList(columns) {
  return columns
    .map((col) => {
      const ident = quoteIdent(col.name);
      if (col.typ === "timestamp with time zone") {
        return `to_char(${ident} AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') AS ${ident}`;
      }
      if (isTimestamp(col.typ)) {
        return `to_char(${ident}, 'YYYY-MM-DD HH24:MI:SS.US') AS ${ident}`;
      }
      return ident;
    })
    .join(", ");
}

function insertValue(value, typ) {
  if (value == null) return null;
  if ((typ === "jsonb" || typ === "json") && typeof value !== "string") return JSON.stringify(value);
  if (typ === "timestamp with time zone" && typeof value === "string" && !/[zZ]|[+-]\d{2}/.test(value)) return `${value}+00`;
  return value;
}

async function readTable(client, table) {
  const columns = await tableColumns(client, table);
  const pk = await primaryKey(client, table);
  const sql = columns.length ? `SELECT ${selectList(columns)} FROM ${quoteIdent(table)}` : `SELECT * FROM ${quoteIdent(table)}`;
  const { rows } = await client.query(sql);
  return { columns, pk, rows };
}

async function readSequence(client, name) {
  const { rows } = await client.query(`SELECT last_value, is_called FROM ${quoteIdent(name)}`);
  const row = rows[0] || {};
  return { last_value: String(row.last_value), is_called: !!row.is_called };
}

async function snapshotSource(source) {
  return withClient(source, async (client) => {
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    try {
      const tables = await listTables(client);
      const sequences = await listSequences(client);
      const data = { tables: {}, sequences: {}, counts: {} };
      for (const table of tables) {
        data.tables[table] = await readTable(client, table);
        data.counts[table] = data.tables[table].rows.length;
      }
      for (const sequence of sequences) data.sequences[sequence] = await readSequence(client, sequence);
      await client.query("COMMIT");
      return data;
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        /* transação já encerrada */
      }
      throw error;
    }
  });
}

/** Lê o marcador no Neon. Não cria o marcador: ausência da tabela significa cutover ainda não feito. */
export async function readNeonCutoverState(dest) {
  if (!dest) throw new Error("destino Neon ausente");
  return withClient(dest, async (client) => {
    const table = await client.query(`SELECT to_regclass($1) AS oid`, [`public.${CUTOVER_TABLE}`]);
    if (!table.rows[0] || !table.rows[0].oid) return { reached: true, done: false, counts: null };
    const { rows } = await client.query(`SELECT counts FROM ${quoteIdent(CUTOVER_TABLE)} WHERE id = $1`, [MARKER_ID]);
    return { reached: true, done: rows.length > 0, counts: rows[0] ? rows[0].counts : null };
  });
}

async function markerDone(client) {
  await client.query(
    `CREATE TABLE IF NOT EXISTS ${quoteIdent(CUTOVER_TABLE)} (
      id integer PRIMARY KEY,
      completed_at timestamptz NOT NULL,
      counts jsonb NOT NULL
    )`,
  );
  const { rows } = await client.query(`SELECT counts FROM ${quoteIdent(CUTOVER_TABLE)} WHERE id = $1`, [MARKER_ID]);
  return rows[0] || null;
}

async function copySnapshot(dest, snapshot) {
  await ensureAppSchema(dest);
  for (const sequence of Object.keys(snapshot.sequences)) {
    await dest.query(`CREATE SEQUENCE IF NOT EXISTS ${quoteIdent(sequence)}`);
  }
  for (const [table, payload] of Object.entries(snapshot.tables)) {
    await ensureDestTable(dest, table, payload.columns, payload.pk);
  }
  const destTables = await listTables(dest);
  for (const table of destTables) {
    await dest.query(`TRUNCATE TABLE ${quoteIdent(table)}`);
  }
  for (const [table, payload] of Object.entries(snapshot.tables)) {
    const columns = payload.columns;
    if (!columns.length) continue;
    const colSql = columns.map((col) => quoteIdent(col.name)).join(", ");
    for (const row of payload.rows) {
      const values = columns.map((col) => insertValue(row[col.name], col.typ));
      const params = values
        .map((value, i) => {
          const typ = columns[i].typ;
          if (typ === "jsonb" || typ === "json") return `$${i + 1}::${typ}`;
          if (typ === "timestamp with time zone") return `$${i + 1}::timestamptz`;
          if (isTimestamp(typ)) return `$${i + 1}::timestamp`;
          return `$${i + 1}`;
        })
        .join(", ");
      await dest.query(`INSERT INTO ${quoteIdent(table)} (${colSql}) VALUES (${params})`, values);
    }
  }
  for (const [sequence, state] of Object.entries(snapshot.sequences)) {
    await dest.query(`SELECT setval($1::regclass, $2::bigint, $3)`, [sequence, state.last_value, state.is_called]);
  }
}

async function verifySnapshot(dest, snapshot) {
  const counts = {};
  for (const [table, payload] of Object.entries(snapshot.tables)) {
    const copied = await readTable(dest, table);
    counts[table] = copied.rows.length;
    if (copied.rows.length !== payload.rows.length) {
      throw new Error(`verificação falhou: ${table} tem ${copied.rows.length} linhas, origem ${payload.rows.length}`);
    }
    if (!tableContentsEqual(payload.rows, copied.rows, payload.columns, payload.pk)) {
      throw new Error(`verificação falhou: conteúdo de ${table} difere da origem`);
    }
  }
  for (const [sequence, state] of Object.entries(snapshot.sequences)) {
    const copied = await readSequence(dest, sequence);
    if (copied.last_value !== state.last_value || copied.is_called !== state.is_called) {
      throw new Error(`verificação falhou: sequência ${sequence} não confere`);
    }
  }
  return counts;
}

/**
 * Copia o banco de origem para o Neon uma única vez.
 * A origem é lida em transação somente leitura. O destino só vale depois
 * da verificação; o marcador entra na mesma transação da cópia.
 */
export async function cutoverToNeon({ source, dest, log = console } = {}) {
  if (!dest) throw new Error("destino Neon ausente");
  return withClient(dest, async (client) => {
    await client.query("BEGIN");
    try {
      await client.query("SELECT pg_advisory_xact_lock($1)", [CUTOVER_LOCK]);
      const done = await markerDone(client);
      if (done) {
        await client.query("COMMIT");
        log.log("neon: migração já concluída; usando Neon");
        return { ok: true, already: true, counts: done.counts };
      }
      if (!source) throw new Error("DATABASE_URL ausente; não dá para copiar para o Neon");
      const snapshot = await snapshotSource(source);
      await copySnapshot(client, snapshot);
      const counts = await verifySnapshot(client, snapshot);
      await client.query(
        `INSERT INTO ${quoteIdent(CUTOVER_TABLE)} (id, completed_at, counts) VALUES ($1, now(), $2::jsonb)`,
        [MARKER_ID, JSON.stringify(counts)],
      );
      await client.query("COMMIT");
      log.log("neon: migração concluída", counts);
      return { ok: true, already: false, counts };
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        /* transação já encerrada */
      }
      throw error;
    }
  });
}
