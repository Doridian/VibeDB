// Importing tables from an Access database (.mdb Jet 3/4, .accdb ACE) with `mdb-reader`. The reader needs a Buffer, which
// the browser (and the Tauri webview) do not have: the `buffer` package stands in for it. Both packages are loaded only
// when an Access file is imported, so they stay out of the main bundle.
//
// What comes across: tables with their columns mapped to our types, an AutoNumber column as the primary key (mdb-reader
// does not expose Jet's indexes), and the rows. What does not: saved queries (they sit in MSysQueries as fragments that
// would have to be put back together), forms, reports, macros, modules, relationships, Complex (attachment / multi-value)
// columns.

import type { DbValue } from '../backend/vdbApi';
import type { VdbFile } from '../db/vdbFile';
import { nextName } from '../db/vdbFile';
import type { SchemaStore } from '../schema/schemaStore';
import { newField, TEXT_SIZE_MAX, type FieldDef, type IndexDef, type TableDef } from '../schema/types';
import { fieldNameFrom, uniqueObjectName } from './textImport';

const lc = (s: string) => s.toLowerCase();
const quote = (s: string) => `"${s.replace(/"/g, '""')}"`;

/** The part of mdb-reader's Column the mapping reads. */
export interface MdbColumn {
  name: string;
  type: string;
  size: number;
  autoLong?: boolean;
  autoUUID?: boolean;
  nullable?: boolean;
  precision?: number;
  scale?: number;
}

/** The part of mdb-reader (MDBReader and Table) the import reads; tests pass a fake. */
export interface MdbSource {
  getTableNames(o?: { normalTables?: boolean; systemTables?: boolean; linkedTables?: boolean }): string[];
  getTable(name: string): {
    rowCount: number;
    getColumns(): MdbColumn[];
    getData(o?: { rowOffset?: number; rowLimit?: number }): Record<string, unknown>[];
  };
}

/** Reads the bytes of an Access file. Rejects with a readable message when it is not one or is password protected. */
export async function openMdb(bytes: Uint8Array): Promise<MdbSource> {
  const g = globalThis as { Buffer?: typeof Buffer; process?: unknown };
  if (!g.Buffer) g.Buffer = (await import('buffer')).Buffer;
  // mdb-reader's browser build pulls in Node crypto shims that look at `process`
  g.process ??= { env: {}, browser: true, version: '', versions: {}, nextTick: (f: (...a: unknown[]) => void, ...a: unknown[]) => queueMicrotask(() => f(...a)) };
  const { default: MDBReader } = await import('mdb-reader');
  try {
    return new MDBReader(g.Buffer.from(bytes)) as unknown as MdbSource;
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    throw new Error(/password|encrypt/i.test(m) ? `This Access database is protected: ${m}` : `The file is not an Access database VibeDB can read (${m}).`);
  }
}

/** What an Access column becomes; null for one that cannot be imported (Complex columns). */
export function mapColumn(c: MdbColumn, index: number): FieldDef | null {
  const name = fieldNameFrom(c.name, index);
  let f: FieldDef;
  switch (c.type) {
    case 'boolean': f = newField(name, 'yesno'); break;
    case 'byte': f = { ...newField(name, 'number'), numberSize: 'byte' }; break;
    case 'integer': f = { ...newField(name, 'number'), numberSize: 'integer' }; break;
    case 'long': f = c.autoLong ? newField(name, 'autonumber') : { ...newField(name, 'number'), numberSize: 'long' }; break;
    case 'bigint': f = { ...newField(name, 'number'), numberSize: 'double' }; break;
    case 'float': f = { ...newField(name, 'number'), numberSize: 'single' }; break;
    case 'double': f = { ...newField(name, 'number'), numberSize: 'double' }; break;
    case 'currency': f = newField(name, 'currency'); break;
    case 'numeric': f = { ...newField(name, 'number'), numberSize: 'decimal', precision: c.precision ?? 18, scale: c.scale ?? 0 }; break;
    case 'datetime': f = newField(name, 'datetime'); break;
    case 'datetimextended': f = { ...newField(name, 'text'), size: 64 }; break;
    case 'memo': f = newField(name, 'memo'); break;
    case 'text': {
      // Jet 4 stores the size in bytes (two per character), Jet 3 in characters
      const chars = c.size > TEXT_SIZE_MAX ? Math.ceil(c.size / 2) : c.size;
      f = { ...newField(name, 'text'), size: Math.max(1, Math.min(TEXT_SIZE_MAX, chars || TEXT_SIZE_MAX)) };
      break;
    }
    case 'repid': f = { ...newField(name, 'text'), size: 38 }; break;
    case 'ole': case 'binary': f = newField(name, 'ole'); break;
    default: return null;   // complex
  }
  // the defaults a new field gets are not what the imported data says
  delete f.defaultValue;
  if (f.type === 'yesno') f.defaultValue = 'No';
  if (c.type === 'boolean') f.format = 'Yes/No';
  if (c.nullable === false && f.type !== 'autonumber' && f.type !== 'yesno') f.required = true;
  return f;
}

/** A column's value as the database stores it. */
export function mapValue(f: FieldDef, v: unknown): DbValue {
  if (v === null || v === undefined) return f.type === 'yesno' ? 0 : null;
  switch (f.type) {
    case 'yesno': return v ? 1 : 0;
    case 'datetime': return v instanceof Date ? dateString(v) : String(v);
    case 'currency': case 'number': case 'autonumber': {
      const n = typeof v === 'bigint' ? Number(v) : Number(v);
      return Number.isFinite(n) ? n : null;
    }
    case 'ole': return bytesValue(v);
    default: return String(v);
  }
}

/** mdb-reader gives dates as UTC so that the UTC parts are the wall-clock time Access shows. */
function dateString(d: Date): string {
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  const day = `${p(d.getUTCFullYear(), 4)}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
  const t = `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
  if (day === '1899-12-30') return t === '00:00:00' ? day : t;
  return t === '00:00:00' ? day : `${day} ${t}`;
}

function bytesValue(v: unknown): DbValue {
  if (!(v instanceof Uint8Array)) return null;
  let s = '';
  for (let i = 0; i < v.length; i += 0x8000) s += String.fromCharCode(...v.subarray(i, i + 0x8000));
  return { blob: btoa(s) };
}

export interface MdbTableInfo { name: string; rows: number; columns: number }

/** The source's user tables (not system or linked ones). */
export function listMdbTables(src: MdbSource): MdbTableInfo[] {
  return src.getTableNames({ normalTables: true, systemTables: false, linkedTables: false })
    .map(name => { const t = src.getTable(name); return { name, rows: t.rowCount, columns: t.getColumns().length }; })
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

export interface MdbImportResult {
  table: string;
  rows: number;
  /** Columns that could not come across. */
  skipped: string[];
}

/** Imports one table under `target` (made unique by the caller): the table, then its rows in one transaction. */
export async function importMdbTable(src: MdbSource, name: string, target: string, schema: SchemaStore, vdb: VdbFile): Promise<MdbImportResult> {
  const table = src.getTable(name);
  const cols = table.getColumns();
  const skipped: string[] = [];
  const mapped: { source: string; field: FieldDef }[] = [];
  cols.forEach((c, i) => {
    const f = mapColumn(c, i);
    if (!f) { skipped.push(c.name); return; }
    if (mapped.some(m => lc(m.field.name) === lc(f.name))) f.name = nextName(f.name, mapped.map(m => m.field.name));
    mapped.push({ source: c.name, field: f });
  });
  if (!mapped.length) throw new Error(`The table '${name}' has no columns that can be imported.`);
  const auto = mapped.find(m => m.field.type === 'autonumber');
  const indexes: IndexDef[] = auto ? [{ name: 'PrimaryKey', primary: true, unique: true, fields: [{ name: auto.field.name }] }] : [];
  const def: TableDef = { name: target, fields: mapped.map(m => m.field), indexes };
  await schema.create(def);
  const sql = `INSERT INTO ${quote(target)} (${mapped.map(m => quote(m.field.name)).join(', ')}) VALUES (${mapped.map(() => '?').join(', ')})`;
  let rows = 0;
  await vdb.transaction(async tx => {
    for (let offset = 0; offset < table.rowCount; offset += 1000) {
      for (const r of table.getData({ rowOffset: offset, rowLimit: 1000 })) {
        await tx.execute(sql, mapped.map(m => mapValue(m.field, r[m.source])));
        rows++;
      }
    }
  });
  return { table: target, rows, skipped };
}

/** Imports the named tables; each gets a free name (`Customers1` when `Customers` exists). */
export async function importMdbTables(
  src: MdbSource, names: string[], schema: SchemaStore, vdb: VdbFile, progress: (name: string) => void = () => {},
): Promise<{ done: MdbImportResult[]; failed: { name: string; error: string }[] }> {
  const done: MdbImportResult[] = [];
  const failed: { name: string; error: string }[] = [];
  for (const name of names) {
    progress(name);
    try {
      const target = await uniqueObjectName(fieldNameFrom(name, 0), schema, vdb);
      done.push(await importMdbTable(src, name, target, schema, vdb));
    } catch (e) {
      failed.push({ name, error: (e instanceof Error ? e.message : String(e)).replace(/^\d+\|/, '') });
    }
  }
  return { done, failed };
}
