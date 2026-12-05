// Exporting: a table or query result as delimited text, and the whole database as a plain SQLite file.
//
// The SQLite export copies through a second connection of the same VdbApi (CREATE statements from sqlite_master, then the
// rows) instead of VACUUM INTO: that works unchanged in the desktop app and in the sql.js harness. The copy leaves out
// everything of VibeDB's own (the vdb_* tables and anything that mentions them). The views are the ones the query store
// keeps for saved select queries without parameters, so those queries come across as views.

import type { DbQueryResult, DbValue, VdbApi } from '../backend/vdbApi';
import type { SqlRunner, VdbFile } from '../db/vdbFile';
import { isUserTable } from '../db/vdbFile';
import { writeDelimited, type WriteOptions } from './csv';

const quote = (s: string) => `"${s.replace(/"/g, '""')}"`;

export type DateFormat = 'iso' | 'us' | 'dmy';

export const DATE_FORMATS: { value: DateFormat; label: string }[] = [
  { value: 'iso', label: 'Year-Month-Day (2000-01-31)' },
  { value: 'us', label: 'Month/Day/Year (1/31/2000)' },
  { value: 'dmy', label: 'Day.Month.Year (31.01.2000)' },
];

export interface CsvExportOptions {
  delimiter: string;
  qualifier: string;
  /** The names of the fields in the first row. */
  fieldNames: boolean;
  dateFormat: DateFormat;
  newline?: string;
}

export const DEFAULT_EXPORT: CsvExportOptions = { delimiter: ',', qualifier: '"', fieldNames: true, dateFormat: 'iso' };

/** A stored date or time ("2000-01-31", "2000-01-31 13:45:00", "13:45:00") in the chosen format. */
export function formatDate(text: string, f: DateFormat): string {
  if (f === 'iso') return text;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}:\d{2}(?::\d{2})?))?$/.exec(text);
  if (!m) return text;
  const day = f === 'us' ? `${Number(m[2])}/${Number(m[3])}/${m[1]}` : `${m[3]}.${m[2]}.${m[1]}`;
  return m[4] ? `${day} ${m[4]}` : day;
}

/** One value as text. `type` is the declared column type ('' for an expression). */
export function cellText(v: DbValue, type: string, dateFormat: DateFormat): string {
  if (v === null) return '';
  if (typeof v === 'object') return '';   // binary data has no place in text
  const t = type.toUpperCase();
  if (/BOOL|YESNO|LOGICAL/.test(t) && typeof v === 'number') return v ? 'Yes' : 'No';
  if (typeof v === 'string' && /DATE|TIME/.test(t)) return formatDate(v, dateFormat);
  return String(v);
}

/** A query result as delimited text. */
export function resultToText(r: DbQueryResult, o: CsvExportOptions): string {
  const rows: string[][] = [];
  if (o.fieldNames) rows.push(r.columns);
  for (const row of r.rows) rows.push(row.map((v, i) => cellText(v, r.types[i] ?? '', o.dateFormat)));
  const w: WriteOptions = { delimiter: o.delimiter, qualifier: o.qualifier, newline: o.newline };
  return writeDelimited(rows, w);
}

/** Every row of table `name` as delimited text. */
export async function tableToText(run: SqlRunner, name: string, o: CsvExportOptions): Promise<string> {
  return resultToText(await run.query(`SELECT * FROM ${quote(name)}`), o);
}

/** A dialog's delimiter choice ("tab", "comma", ...) as the character. */
export const DELIMITERS: { value: string; label: string; char: string }[] = [
  { value: 'comma', label: 'Comma', char: ',' },
  { value: 'tab', label: 'Tab', char: '\t' },
  { value: 'semicolon', label: 'Semicolon', char: ';' },
  { value: 'space', label: 'Space', char: ' ' },
];

// -- plain SQLite ---------------------------------------------------------------------------------------------------

export interface SqliteExportResult { tables: number; views: number; rows: number }

const mentionsVdb = (sql: string): boolean => /\bvdb_/i.test(sql);

/**
 * Copies the database into the SQLite file at `dest` (replacing what it holds): user tables with their rows and indexes,
 * the triggers and views that do not use VibeDB's system tables.
 */
export async function exportSqlite(vdb: VdbFile, api: VdbApi, dest: string, progress: (what: string) => void = () => {}): Promise<SqliteExportResult> {
  const id = await api.open(dest);
  const out: SqlRunner = { query: (s, p = []) => api.query(id, s, p), execute: (s, p = []) => api.execute(id, s, p) };
  try {
    await out.execute('PRAGMA foreign_keys=OFF');
    // an existing file is emptied first
    const old = await out.query("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND type IN ('view', 'trigger', 'table')");
    for (const type of ['view', 'trigger', 'table']) {
      for (const r of old.rows.filter(x => x[0] === type)) await out.execute(`DROP ${type.toUpperCase()} IF EXISTS ${quote(String(r[1]))}`);
    }
    const master = await vdb.query("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid");
    const objs = master.rows.map(r => ({ type: String(r[0]), name: String(r[1]), table: String(r[2]), sql: String(r[3]) }));
    const tables = objs.filter(o => o.type === 'table' && isUserTable(o.name));
    const result: SqliteExportResult = { tables: 0, views: 0, rows: 0 };
    for (const t of tables) {
      progress(t.name);
      await out.execute(t.sql);
      result.tables++;
    }
    for (const t of tables) {
      progress(t.name);
      for (let offset = 0; ; offset += 1000) {
        const chunk = await vdb.query(`SELECT * FROM ${quote(t.name)} LIMIT 1000 OFFSET ${offset}`);
        if (!chunk.rows.length) break;
        const sql = `INSERT INTO ${quote(t.name)} (${chunk.columns.map(quote).join(', ')}) VALUES (${chunk.columns.map(() => '?').join(', ')})`;
        await out.execute('BEGIN');
        try {
          for (const r of chunk.rows) await out.execute(sql, r as DbValue[]);
          await out.execute('COMMIT');
        } catch (e) {
          await out.execute('ROLLBACK').catch(() => {});
          throw e;
        }
        result.rows += chunk.rows.length;
        if (chunk.rows.length < 1000) break;
      }
    }
    const userTables = new Set(tables.map(t => t.name));
    for (const o of objs) {
      if (o.type === 'index' && userTables.has(o.table) && !mentionsVdb(o.sql)) await out.execute(o.sql);
    }
    for (const o of objs) {
      if (o.type === 'trigger' && userTables.has(o.table) && !mentionsVdb(o.sql)) await out.execute(o.sql).catch(() => {});
      if (o.type === 'view' && !mentionsVdb(o.sql)) {
        try { await out.execute(o.sql); result.views++; } catch { /* a view over something that did not come across */ }
      }
    }
    return result;
  } finally {
    await api.close(id).catch(() => {});
  }
}

/** True when the SQLite file at `path` already holds tables (to ask before replacing it). */
export async function hasTables(api: VdbApi, path: string): Promise<boolean> {
  const id = await api.open(path);
  try {
    const r = await api.query(id, "SELECT count(*) FROM sqlite_master WHERE type = 'table'");
    return Number(r.rows[0][0]) > 0;
  } catch {
    return true;
  } finally {
    await api.close(id).catch(() => {});
  }
}
