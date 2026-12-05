// Importing from another .vdb or any SQLite file: the source is opened as a second connection through the same VdbApi the
// open database uses (this works in the desktop app and in the sql.js harness, where ATTACH could not see the other file).
// The source is only read: it is never given vdb_* tables. A .vdb brings its table properties (vdb_tabledefs: captions,
// formats, validation rules ...) and can also bring its queries, forms, reports and modules (vdb_objects).

import type { DbValue, VdbApi } from '../backend/vdbApi';
import type { SqlRunner, VdbFile, ObjectKind } from '../db/vdbFile';
import { isUserTable, OBJECT_KINDS } from '../db/vdbFile';
import type { SchemaStore } from '../schema/schemaStore';
import { fieldNameFrom, uniqueObjectName } from './textImport';
import { nextName } from '../db/vdbFile';

const lc = (s: string) => s.toLowerCase();
const quote = (s: string) => `"${s.replace(/"/g, '""')}"`;

export interface SourceTable { name: string; rows: number }
export interface SourceObject { kind: ObjectKind; name: string }

/** A database opened for reading. */
export class SourceDb {
  private constructor(
    private readonly api: VdbApi, private readonly id: number, readonly path: string,
    /** The file has vdb_tabledefs / vdb_objects (it was made by VibeDB). */
    readonly isVdb: boolean, private readonly hasDefs: boolean,
  ) {}

  /** Opens `path`; rejects when it is not a SQLite database. */
  static async open(api: VdbApi, path: string): Promise<SourceDb> {
    const id = await api.open(path);
    try {
      const r = await api.query(id, "SELECT name FROM sqlite_master WHERE type = 'table'");
      const names = new Set(r.rows.map(x => lc(String(x[0]))));
      return new SourceDb(api, id, path, names.has('vdb_meta') && names.has('vdb_objects'), names.has('vdb_tabledefs'));
    } catch (e) {
      await api.close(id).catch(() => {});
      throw e;
    }
  }

  /** The source through a SqlRunner. A missing vdb_tabledefs reads as empty, so SchemaStore can read plain SQLite files. */
  get run(): SqlRunner {
    return {
      query: async (sql, params = []) => {
        if (!this.hasDefs && /\bvdb_tabledefs\b/.test(sql)) return { columns: [], types: [], rows: [] };
        return this.api.query(this.id, sql, params);
      },
      execute: (sql, params = []) => this.api.execute(this.id, sql, params),
    };
  }

  async tables(): Promise<SourceTable[]> {
    const r = await this.run.query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name COLLATE NOCASE");
    const out: SourceTable[] = [];
    for (const row of r.rows) {
      const name = String(row[0]);
      if (!isUserTable(name)) continue;
      const c = await this.run.query(`SELECT count(*) FROM ${quote(name)}`);
      out.push({ name, rows: Number(c.rows[0][0]) });
    }
    return out;
  }

  /** The queries, forms, reports and modules of a .vdb (nothing for other files). */
  async objects(): Promise<SourceObject[]> {
    if (!this.isVdb) return [];
    const r = await this.run.query('SELECT kind, name FROM vdb_objects ORDER BY kind, name COLLATE NOCASE');
    return r.rows.map(x => ({ kind: String(x[0]) as ObjectKind, name: String(x[1]) })).filter(o => OBJECT_KINDS.includes(o.kind));
  }

  async object(kind: ObjectKind, name: string): Promise<string | null> {
    const r = await this.run.query('SELECT data FROM vdb_objects WHERE kind = ? AND name = ?', [kind, name]);
    return r.rows.length ? String(r.rows[0][0]) : null;
  }

  close(): Promise<void> { return this.api.close(this.id); }
}

export interface VdbTableResult { table: string; rows: number }

/** Copies one table (structure, then rows in chunks) under the name `target`. */
export async function importSourceTable(src: SourceDb, name: string, target: string, schema: SchemaStore, vdb: VdbFile): Promise<VdbTableResult> {
  const def = await schema.getWith(src.run, name);
  if (!def) throw new Error(`The table '${name}' does not exist in the source.`);
  await schema.create({ ...def, name: target });
  let rows = 0;
  let ordered = true;
  for (let offset = 0; ; offset += 1000) {
    let chunk;
    try {
      chunk = await src.run.query(`SELECT * FROM ${quote(name)}${ordered ? ' ORDER BY rowid' : ''} LIMIT 1000 OFFSET ${offset}`);
    } catch (e) {
      if (!ordered) throw e;
      ordered = false;   // WITHOUT ROWID
      offset -= 1000;
      continue;
    }
    if (!chunk.rows.length) break;
    const sql = `INSERT INTO ${quote(target)} (${chunk.columns.map(quote).join(', ')}) VALUES (${chunk.columns.map(() => '?').join(', ')})`;
    await vdb.transaction(async tx => {
      for (const r of chunk.rows) await tx.execute(sql, r as DbValue[]);
    });
    rows += chunk.rows.length;
    if (chunk.rows.length < 1000) break;
  }
  return { table: target, rows };
}

export interface ImportOutcome {
  tables: VdbTableResult[];
  objects: SourceObject[];
  failed: { name: string; error: string }[];
}

/** Imports the tables (each under a free name: `Customers1` when `Customers` exists) and then the objects the same way. */
export async function importFromSource(
  src: SourceDb, tableNames: string[], objects: SourceObject[], schema: SchemaStore, vdb: VdbFile,
  progress: (what: string) => void = () => {},
): Promise<ImportOutcome> {
  const out: ImportOutcome = { tables: [], objects: [], failed: [] };
  for (const name of tableNames) {
    progress(name);
    try {
      const target = await uniqueObjectName(fieldNameFrom(name, 0), schema, vdb);
      out.tables.push(await importSourceTable(src, name, target, schema, vdb));
    } catch (e) {
      out.failed.push({ name, error: (e instanceof Error ? e.message : String(e)).replace(/^\d+\|/, '') });
    }
  }
  for (const o of objects) {
    progress(o.name);
    try {
      const data = await src.object(o.kind, o.name);
      if (data === null) throw new Error(`The ${o.kind} '${o.name}' does not exist in the source.`);
      let target = o.name;
      if (o.kind === 'query') target = await uniqueObjectName(o.name, schema, vdb);
      else {
        const taken = (await vdb.objects(o.kind)).map(x => x.name);
        if (taken.some(t => lc(t) === lc(o.name))) target = nextName(o.name, taken);
      }
      await vdb.saveObject(o.kind, target, data);
      out.objects.push({ kind: o.kind, name: target });
    } catch (e) {
      out.failed.push({ name: o.name, error: (e instanceof Error ? e.message : String(e)).replace(/^\d+\|/, '') });
    }
  }
  return out;
}
