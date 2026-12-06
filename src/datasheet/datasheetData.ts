// The records behind a Datasheet, without any DOM: which records there are (in the current sort and filter order), their
// values in windows, and saving changes. Records are identified by rowid, or by the primary key in a table without one
// (WITHOUT ROWID); a view or a table with neither is read-only.
//
// For virtual scrolling the ordered list of record keys is read once per sort/filter (cheap even for 100k rows) and row
// windows are fetched by key. A record added or changed stays where it is until the next requery, as in the classic tool.

import { parseDbError, type DbValue } from '../backend/vdbApi';
import type { VdbFile } from '../db/vdbFile';
import { inferField, q } from '../schema/ddl';
import { displayText, parseInput, type ParseResult } from '../schema/fieldValues';
import type { SchemaStore } from '../schema/schemaStore';
import { normalizeField, primaryKey, type FieldDef, type TableDef } from '../schema/types';
import type { ColumnLooks } from '../query/resultColumns';
import { isPasswordMask, maskedText } from '../schema/inputMask';
import { formWhere, type FormCriteria } from './filterForm';
import { loadLookup, lookupRow, lookupText, type LookupList } from './lookup';

export type RecordKey = DbValue[];

/** A read-only datasheet over the result of a SELECT (already SQLite SQL, positional ?N parameters). */
export interface DatasheetSource {
  title: string; sql: string; params: DbValue[];
  /** Where the columns come from (Format, Decimal Places, Caption of table fields; Currency for CCur), when known. */
  columns?: ColumnLooks;
}

export interface SortOrder { field: string; descending?: boolean }
/** Filter By Selection: the field equals `value`; `exclude`: Filter Excluding Selection. */
export interface FilterTerm {
  field: string; value: DbValue; exclude?: boolean;
  /** A partial selection: the text begins with, ends with or contains `value` (Like "sel*", "*sel", "*sel*"). */
  like?: 'start' | 'end' | 'any';
}

/** `s` for LIKE ... ESCAPE '\'. */
const likeEscape = (s: string) => s.replace(/[\\%_]/g, c => '\\' + c);

export type FindMatch = 'whole' | 'any' | 'start';
export interface FindOptions {
  what: string;
  /** The field index to look in, or null for every field. */
  field: number | null;
  match: FindMatch;
  matchCase: boolean;
}
/** `text` with Find What replaced by `repl` the way Replace does: the whole field, every occurrence, or the start. Null when it does not match. */
export function replaceText(text: string, o: Pick<FindOptions, 'what' | 'match' | 'matchCase'>, repl: string): string | null {
  if (!o.what) return null;
  const hay = o.matchCase ? text : lc(text), want = o.matchCase ? o.what : lc(o.what);
  if (o.match === 'whole') return hay === want ? repl : null;
  if (o.match === 'start') return hay.startsWith(want) ? repl + text.slice(o.what.length) : null;
  if (!hay.includes(want)) return null;
  let out = '', i = 0;
  for (;;) {
    const j = hay.indexOf(want, i);
    if (j < 0) return out + text.slice(i);
    out += text.slice(i, j) + repl;
    i = j + want.length;
  }
}

export interface CellPos { row: number; col: number }

/** Rows kept in memory at most; beyond that the cache starts over with the window being read. */
const CACHE_LIMIT = 5000;
const FIND_CHUNK = 500;

const lc = (s: string) => s.toLowerCase();
const isText = (f: FieldDef) => f.type === 'text' || f.type === 'memo' || f.type === 'hyperlink';
const keyString = (k: RecordKey): string => JSON.stringify(k);

/** How records of a table are told apart: SQL expressions for the key columns, or none (read-only). */
interface Identity { cols: string[]; rowid: boolean }

export class DatasheetData {
  def!: TableDef;
  /** Why the records cannot be changed, or null when they can. */
  readOnlyReason: string | null = null;
  /** The layout (widths, hidden and frozen columns) can be saved: a real table, not a view or query result. */
  layoutStorable = false;
  sort: SortOrder | null = null;
  filters: FilterTerm[] = [];
  /** Filter By Form: the criteria per "Look for"/"Or" tab (empty: none). */
  formTabs: FormCriteria[] = [];
  /** A form's own restriction and order (SQLite SQL over the table's columns): its Filter, its link to the main form, its
   *  OrderBy. Applied before the datasheet's own filters and sort; set it, then `requery`. */
  scope: { where?: { sql: string; params: DbValue[] }; orderBy?: string } = {};
  private identity: Identity = { cols: [], rowid: false };
  private lookups = new Map<number, LookupList>();
  /** The keys in order (keyed tables); a read-only table without keys has only a count. */
  private keys: RecordKey[] = [];
  private total = 0;
  private cache = new Map<string, DbValue[]>();

  private constructor(private readonly vdb: VdbFile, private readonly schema: SchemaStore, readonly table: string, readonly source?: DatasheetSource) {}

  static async open(vdb: VdbFile, schema: SchemaStore, table: string, source?: DatasheetSource): Promise<DatasheetData> {
    const d = new DatasheetData(vdb, schema, table, source);
    await d.reload();
    return d;
  }

  get readOnly(): boolean { return this.readOnlyReason !== null; }
  get count(): number { return this.total; }
  get filtered(): boolean { return this.filters.length > 0 || this.formActive(); }
  get fields(): FieldDef[] { return this.def.fields; }
  lookup(col: number): LookupList | undefined { return this.lookups.get(col); }

  /** Reads the design, the lookup lists and the records again (the table changed elsewhere). */
  async reload(): Promise<void> {
    if (this.source) return this.reloadSource();
    const tableDef = await this.schema.get(this.table);
    this.layoutStorable = !!tableDef;
    const def = tableDef ?? await this.viewDef();
    if (!def) throw new Error(`3078|The table '${this.table}' does not exist.`);
    this.def = def;
    this.identity = await this.findIdentity();
    this.readOnlyReason = this.identity.cols.length ? null
      : (await this.isView() ? 'Views are read-only.' : 'This table has neither a rowid nor a primary key, so its records cannot be changed.');
    const names = new Set(def.fields.map(f => lc(f.name)));
    if (this.sort && !names.has(lc(this.sort.field))) this.sort = null;
    this.filters = this.filters.filter(t => names.has(lc(t.field)));
    this.lookups.clear();
    for (const [i, f] of def.fields.entries()) {
      const l = await loadLookup(this.vdb, f);
      if (l) this.lookups.set(i, l);
    }
    await this.requery();
  }

  /** FROM clause and its parameters: the table, or the source query as a subquery. */
  private from(): { sql: string; params: DbValue[] } {
    return this.source ? { sql: `(${this.source.sql})`, params: this.source.params } : { sql: q(this.def.name), params: [] };
  }

  private async reloadSource(): Promise<void> {
    const src = this.source!;
    const r = await this.vdb.query(`SELECT * FROM (${src.sql}) LIMIT 200`, src.params);
    const fields = r.columns.map((name, i) => {
      let f: FieldDef;
      const v = r.rows.map(row => row[i]).find(x => x !== null);
      if (r.types[i]) f = inferField(name, r.types[i]);
      else if (typeof v === 'number') f = inferField(name, Number.isInteger(v) && r.rows.every(row => row[i] === null || Number.isInteger(row[i])) ? 'INTEGER' : 'DOUBLE');
      else if (v !== undefined && typeof v === 'object') f = inferField(name, 'BLOB');
      else f = inferField(name, '');
      const look = src.columns?.byName[lc(name)] ?? src.columns?.rest;
      // the origin's type only where it can show the same values (a number stays a number, text stays text)
      return look ? normalizeField({ ...f, ...look, name }) : f;
    });
    this.layoutStorable = false;
    this.def = { name: src.title, fields, indexes: [] };
    this.identity = { cols: [], rowid: false };
    this.readOnlyReason = 'This Recordset is not updateable.';
    const names = new Set(fields.map(f => lc(f.name)));
    if (this.sort && !names.has(lc(this.sort.field))) this.sort = null;
    this.filters = this.filters.filter(t => names.has(lc(t.field)));
    this.lookups.clear();
    await this.requery();
  }

  /** Reads field `col`'s lookup list again (the row source table may have changed since). True when it differs now. */
  async reloadLookup(col: number): Promise<boolean> {
    const f = this.def.fields[col];
    if (!f || !f.lookup) return false;
    const before = JSON.stringify(this.lookups.get(col)?.rows ?? null);
    const l = await loadLookup(this.vdb, f);
    if (l) this.lookups.set(col, l); else this.lookups.delete(col);
    return JSON.stringify(l?.rows ?? null) !== before;
  }

  private async isView(): Promise<boolean> {
    const r = await this.vdb.query("SELECT 1 FROM sqlite_master WHERE type = 'view' AND name = ? COLLATE NOCASE", [this.table]);
    return r.rows.length > 0;
  }

  /** A view's columns as fields (SchemaStore only knows tables). */
  private async viewDef(): Promise<TableDef | null> {
    if (!await this.isView()) return null;
    const info = await this.vdb.query(`PRAGMA table_info(${q(this.table)})`);
    return { name: this.table, fields: info.rows.map(r => inferField(String(r[1]), String(r[2] ?? ''))), indexes: [] };
  }

  private async findIdentity(): Promise<Identity> {
    if (await this.isView()) return { cols: [], rowid: false };
    const s = await this.vdb.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", [this.def.name]);
    const withoutRowid = /\bWITHOUT\s+ROWID\b/i.test(String(s.rows[0]?.[0] ?? '').replace(/'(?:[^']|'')*'/g, "''"));
    const pk = primaryKey(this.def);
    if (withoutRowid) return { cols: pk ? pk.fields.map(x => q(x.name)) : [], rowid: false };
    const names = new Set(this.def.fields.map(f => lc(f.name)));
    // a column may itself be called rowid; SQLite has two more names for the same thing
    const alias = ['rowid', '_rowid_', 'oid'].find(a => !names.has(a));
    if (alias) return { cols: [alias], rowid: true };
    return { cols: pk ? pk.fields.map(x => q(x.name)) : [], rowid: false };
  }

  // -- reading ---------------------------------------------------------------------------------------------------------

  private col(name: string): FieldDef {
    const f = this.def.fields.find(x => lc(x.name) === lc(name));
    if (!f) throw new Error(`3061|There is no field '${name}'.`);
    return f;
  }

  private formCondition(tabs = this.formTabs): { sql: string; params: DbValue[] } | null {
    return formWhere(this.def.fields, tabs, (f, text) => {
      const l = this.lookups.get(this.def.fields.indexOf(f));
      const row = l && lookupRow(l, text);
      return row ? row[l.bound] : undefined;
    });
  }

  private formActive(): boolean { try { return this.formCondition() !== null; } catch { return false; } }

  /** Sets the Filter By Form criteria (throws CriterionError when one does not fit its field) and reads the records again. */
  async setForm(tabs: FormCriteria[]): Promise<void> {
    this.formCondition(tabs);
    this.formTabs = tabs;
    await this.requery();
  }

  private whereSql(): { sql: string; params: DbValue[] } {
    const parts: string[] = [];
    const params: DbValue[] = [];
    if (this.scope.where) { parts.push(`(${this.scope.where.sql})`); params.push(...this.scope.where.params); }
    const form = this.formCondition();
    if (form) { parts.push(`(${form.sql})`); params.push(...form.params); }
    for (const t of this.filters) {
      const f = this.col(t.field), c = q(f.name);
      if (t.like && typeof t.value === 'string') {
        const pat = (t.like === 'start' ? '' : '%') + likeEscape(t.value) + (t.like === 'end' ? '' : '%');
        parts.push(`${t.exclude ? 'NOT ' : ''}COALESCE(${c} LIKE ? ESCAPE '\\', 0)`);
        params.push(pat);
      } else if (t.value === null) parts.push(t.exclude ? `${c} IS NOT NULL` : `${c} IS NULL`);
      else if (f.type === 'yesno') parts.push((Number(t.value) !== 0) !== !!t.exclude ? `${c} <> 0` : `${c} = 0`);
      else {
        const coll = isText(f) ? ' COLLATE NOCASE' : '';
        parts.push(t.exclude ? `(${c} <> ?${coll} OR ${c} IS NULL)` : `${c} = ?${coll}`);
        params.push(t.value);
      }
    }
    return { sql: parts.length ? ` WHERE ${parts.join(' AND ')}` : '', params };
  }

  private orderSql(): string {
    const parts: string[] = [];
    if (this.sort) {
      const f = this.col(this.sort.field);
      parts.push(`${q(f.name)}${isText(f) ? ' COLLATE NOCASE' : ''}${this.sort.descending ? ' DESC' : ''}`);
    }
    if (this.scope.orderBy) parts.push(this.scope.orderBy);
    // then the primary key (the order a table opens in), then the record key so the order is stable
    const pk = primaryKey(this.def);
    if (pk) parts.push(...pk.fields.map(x => q(x.name) + (x.descending ? ' DESC' : '')));
    parts.push(...this.identity.cols);
    return parts.length ? ` ORDER BY ${parts.join(', ')}` : '';
  }

  private selectList(): string {
    // OLE values are never shown, so only whether there is one is read
    return this.def.fields.map(f => (f.type === 'ole' ? `(${q(f.name)} IS NOT NULL)` : q(f.name))).join(', ');
  }

  private fromRow(r: DbValue[]): DbValue[] {
    return this.def.fields.map((f, i) => (f.type === 'ole' ? (Number(r[i]) ? { blob: '' } : null) : r[i]));
  }

  /** Reads which records there are again (after the sort or filter changed, or the data elsewhere). */
  async requery(): Promise<void> {
    this.cache.clear();
    const w = this.whereSql();
    if (this.identity.cols.length) {
      const r = await this.vdb.query(`SELECT ${this.identity.cols.join(', ')} FROM ${q(this.def.name)}${w.sql}${this.orderSql()}`, w.params);
      this.keys = r.rows;
      this.total = r.rows.length;
    } else {
      const f = this.from();
      const r = await this.vdb.query(`SELECT count(*) FROM ${f.sql}${w.sql}`, [...f.params, ...w.params]);
      this.keys = [];
      this.total = Number(r.rows[0][0]);
    }
  }

  private cacheKey(row: number): string { return this.identity.cols.length ? keyString(this.keys[row]) : `#${row}`; }

  /** The values of record `row` if they have been read (see `load`). */
  row(row: number): DbValue[] | undefined {
    return row >= 0 && row < this.total ? this.cache.get(this.cacheKey(row)) : undefined;
  }

  /** Makes sure records [start, end) are in memory. */
  async load(start: number, end: number): Promise<void> {
    start = Math.max(0, start);
    end = Math.min(this.total, end);
    let missing: number[] = [];
    for (let i = start; i < end; i++) if (!this.cache.has(this.cacheKey(i))) missing.push(i);
    if (!missing.length) return;
    if (this.cache.size + missing.length > CACHE_LIMIT) {
      this.cache.clear();
      missing = Array.from({ length: end - start }, (_, i) => start + i);
    }
    if (this.identity.cols.length) await this.loadByKey(missing.map(i => this.keys[i]));
    else await this.loadByOffset(missing[0], missing[missing.length - 1] + 1);
  }

  private keyMatch(keys: RecordKey[]): { sql: string; params: DbValue[] } {
    const cols = this.identity.cols;
    if (cols.length === 1) return { sql: `${cols[0]} IN (${keys.map(() => '?').join(', ')})`, params: keys.map(k => k[0]) };
    const tuple = `(${cols.map(() => '?').join(', ')})`;
    return { sql: `(${cols.join(', ')}) IN (VALUES ${keys.map(() => tuple).join(', ')})`, params: keys.flat() };
  }

  private async loadByKey(keys: RecordKey[]): Promise<void> {
    const n = this.identity.cols.length;
    const m = this.keyMatch(keys);
    const r = await this.vdb.query(`SELECT ${this.identity.cols.join(', ')}, ${this.selectList()} FROM ${q(this.def.name)} WHERE ${m.sql}`, m.params);
    for (const row of r.rows) this.cache.set(keyString(row.slice(0, n)), this.fromRow(row.slice(n)));
    // a record deleted elsewhere: an empty row until the next requery
    for (const k of keys) if (!this.cache.has(keyString(k))) this.cache.set(keyString(k), this.def.fields.map(() => null));
  }

  private async loadByOffset(start: number, end: number): Promise<void> {
    const w = this.whereSql();
    const f = this.from();
    const r = await this.vdb.query(`SELECT ${this.selectList()} FROM ${f.sql}${w.sql}${this.orderSql()} LIMIT ? OFFSET ?`, [...f.params, ...w.params, end - start, start]);
    r.rows.forEach((row, i) => this.cache.set(`#${start + i}`, this.fromRow(row)));
  }

  // -- sort and filter -------------------------------------------------------------------------------------------------

  async setSort(sort: SortOrder | null): Promise<void> {
    this.sort = sort;
    await this.requery();
  }

  async addFilter(t: FilterTerm): Promise<void> {
    this.filters.push(t);
    await this.requery();
  }

  async removeFilterSort(): Promise<void> {
    this.filters = [];
    this.formTabs = [];
    this.sort = null;
    await this.requery();
  }

  // -- changing --------------------------------------------------------------------------------------------------------

  private checkWritable(): void {
    if (this.readOnlyReason) throw new Error(`3027|${this.readOnlyReason}`);
  }

  private whereKey(row: number): { sql: string; params: DbValue[] } {
    const k = this.keys[row];
    return { sql: this.identity.cols.map(c => `${c} IS ?`).join(' AND '), params: [...k] };
  }

  /** Saves `changes` (by field name) to record `row`; only those fields are written. */
  async update(row: number, changes: Record<string, DbValue>): Promise<void> {
    this.checkWritable();
    const names = Object.keys(changes);
    if (!names.length) return;
    const w = this.whereKey(row);
    const r = await this.vdb.execute(
      `UPDATE ${q(this.def.name)} SET ${names.map(n => `${q(this.col(n).name)} = ?`).join(', ')} WHERE ${w.sql}`,
      [...names.map(n => changes[n]), ...w.params]);
    if (r.rowsAffected === 0) throw new Error('3167|The record was deleted by another program. Refresh to see the current records.');
    const old = keyString(this.keys[row]);
    if (!this.identity.rowid) {
      // the primary key itself may have changed
      this.keys[row] = this.keys[row].map((v, i) => {
        const name = this.identity.cols[i];
        const hit = names.find(n => q(this.col(n).name) === name);
        return hit === undefined ? v : changes[hit];
      });
    }
    this.cache.delete(old);
    await this.load(row, row + 1);
  }

  /** Adds a record with `values` (by field name; nulls are left to the table's defaults). Its row index. */
  async insert(values: Record<string, DbValue>): Promise<number> {
    this.checkWritable();
    const names = Object.keys(values).filter(n => values[n] !== null);
    const sql = names.length
      ? `INSERT INTO ${q(this.def.name)} (${names.map(n => q(this.col(n).name)).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`
      : `INSERT INTO ${q(this.def.name)} DEFAULT VALUES`;
    const given = (c: string) => { const n = names.find(x => q(this.col(x).name) === c); return n === undefined ? null : values[n]; };
    let key: RecordKey;
    if (this.identity.rowid) key = [(await this.vdb.execute(sql, names.map(n => values[n]))).lastInsertRowid];
    else if (this.identity.cols.every(c => given(c) !== null)) {
      await this.vdb.execute(sql, names.map(n => values[n]));
      key = this.identity.cols.map(given);
    } else {
      // a key column left to its SQL default: the database says what it got
      const r = await this.vdb.query(`${sql} RETURNING ${this.identity.cols.join(', ')}`, names.map(n => values[n]));
      key = r.rows[0] ?? this.identity.cols.map(given);
    }
    this.keys.push(key);
    this.total++;
    await this.load(this.total - 1, this.total);
    return this.total - 1;
  }

  /** Deletes records [start, end). */
  async remove(start: number, end: number): Promise<void> {
    this.checkWritable();
    const keys = this.keys.slice(start, end);
    await this.vdb.transaction(async tx => {
      for (let i = 0; i < keys.length; i += 200) {
        const m = this.keyMatch(keys.slice(i, i + 200));
        await tx.execute(`DELETE FROM ${q(this.def.name)} WHERE ${m.sql}`, m.params);
      }
    });
    for (const k of keys) this.cache.delete(keyString(k));
    this.keys.splice(start, end - start);
    this.total = this.keys.length;
  }

  /** The row of the record with `key` now, or -1. */
  indexOf(key: RecordKey): number {
    const s = keyString(key);
    return this.keys.findIndex(k => keyString(k) === s);
  }

  /** The key of record `row` (null for a read-only table without keys). */
  keyOf(row: number): RecordKey | null { return this.keys[row] ?? null; }

  // -- values and text -------------------------------------------------------------------------------------------------

  /** What cell `col` shows for `v`: the lookup list's text, or the value through the field's Format. */
  cellText(col: number, v: DbValue): string {
    const f = this.def.fields[col];
    if (f?.inputMask && f.type === 'text' && v !== null && !this.lookups.has(col)) {
      const masked = maskedText(f.inputMask, String(v));
      // a Format overrides the mask's display (but never the Password mask)
      if (masked !== null && (!f.format || isPasswordMask(f.inputMask))) return masked;
    }
    const l = this.lookups.get(col);
    if (l && v !== null) {
      const t = lookupText(l, v);
      if (t !== undefined) return t;
    }
    return displayText(this.def.fields[col], v);
  }

  /** What typing `text` into field `col` stores; a lookup field takes the bound column of the item whose text it is. */
  parseCell(col: number, text: string): ParseResult {
    const f = this.def.fields[col];
    const l = this.lookups.get(col);
    if (!l || text.trim() === '') return parseInput(f, text);
    const row = lookupRow(l, text);
    if (row) {
      const v = row[l.bound];
      return typeof v === 'string' && !isText(f) ? parseInput(f, v) : { ok: true, value: v };
    }
    if (l.limitToList) return { ok: false, error: "The text you entered isn't an item in the list.\n\nSelect an item from the list, or enter text that matches one of the listed items." };
    return parseInput(f, text);
  }

  /** The next cell after `from` (row-major, wrapping around) whose text matches, or null. */
  async find(o: FindOptions, from: CellPos): Promise<CellPos | null> {
    const cols = o.field === null ? this.def.fields.map((_, i) => i) : [o.field];
    const want = o.matchCase ? o.what : lc(o.what);
    const hit = (col: number, v: DbValue): boolean => {
      const raw = this.cellText(col, v);
      const t = o.matchCase ? raw : lc(raw);
      return o.match === 'whole' ? t === want : o.match === 'start' ? t.startsWith(want) : t.includes(want);
    };
    const n = this.total;
    if (!n || !want) return null;
    // rows from the current one round to it again; in the current row only cells after (and, at the end, before) `from`
    for (let k = 0; k <= n; k += FIND_CHUNK) {
      const first = from.row + k;
      await this.loadWrapped(first, Math.min(first + FIND_CHUNK, from.row + n + 1));
      for (let j = first; j < Math.min(first + FIND_CHUNK, from.row + n + 1); j++) {
        const row = j % n;
        if (!this.row(row)) await this.load(row, row + 1);   // dropped when the cache started over
        const values = this.row(row)!;
        for (const c of cols) {
          if (j === from.row && c <= from.col) continue;
          if (j === from.row + n && c > from.col) continue;
          if (hit(c, values[c])) return { row, col: c };
        }
      }
    }
    return null;
  }

  private async loadWrapped(start: number, end: number): Promise<void> {
    const n = this.total;
    for (let i = start; i < end;) {
      const row = i % n, len = Math.min(end - i, n - row);
      await this.load(row, row + len);
      i += len;
    }
  }

  /** A database error as the message the user sees, naming the field (UNIQUE, NOT NULL, CHECK, foreign keys). */
  errorText(e: unknown, deleting = false): string {
    const { number, message } = parseDbError(e);
    const caption = (name: string) => {
      const f = this.def.fields.find(x => lc(x.name) === lc(name));
      return f?.caption || f?.name || name;
    };
    const cols = (s: string) => s.split(',').map(p => `'${caption(p.trim().replace(/^.*?\./, ''))}'`).join(', ');
    if (number === 3022) {
      const m = /constraint failed:\s*(.+)$/i.exec(message);
      return 'The changes you requested to the table were not successful because they would create duplicate values in the '
        + `index or primary key${m ? ` (${cols(m[1])})` : ''}. Change the data in the field or fields that contain duplicate data and try again.`;
    }
    if (number === 3314) {
      const m = /constraint failed:\s*(.+)$/i.exec(message);
      return m ? `You must enter a value in the ${cols(m[1])} field.` : message;
    }
    if (number === 3201 || (number === 3317 && /foreign key/i.test(message))) {
      return deleting
        ? 'The record cannot be deleted or changed because a related table includes related records.'
        : 'You cannot add or change a record because a related record is required in another table.';
    }
    if (number === 3317) {
      if (/foreign key/i.test(message)) return 'You cannot add or change a record because a related record is required in another table.';
      if (/CHECK constraint failed:\s*vdbt\.rule/i.test(message)) {
        return this.def.validationText?.trim() || `One or more values are prohibited by the validation rule '${this.def.validationRule ?? ''}' set for '${this.def.name}'.`;
      }
      const m = /CHECK constraint failed:\s*vdbf\.(.+)$/i.exec(message);
      const rule = m && this.def.fields.find(x => lc(x.name) === lc(m[1].trim()));
      if (rule && rule.validationText?.trim()) return rule.validationText.trim();
      if (m) return `The value in the '${caption(m[1].trim())}' field isn't valid for this field (it is too long, out of range, or empty where that is not allowed).`;
      return `One or more values are prohibited by a rule set for the table '${this.def.name}'.\n\n${message}`;
    }
    return message;
  }
}
