// The tables of a .vdb as TableDefs: read from SQLite's own schema (columns, primary key, indexes, NOT NULL: the truth,
// so tables that plain SQL or a program made or changed show up as they are) merged with the metadata in vdb_tabledefs
// (data types SQLite cannot tell apart, Caption, Format, Validation Rule, Lookup ...).
//
// Changing a table's design rebuilds it, the way SQLite recommends for anything ALTER TABLE cannot do: a new table is
// made, the data copied over with conversions, the old one dropped and the new one renamed, all in one transaction.
// Foreign keys and the table's own triggers are carried over; a table using SQL the model cannot reproduce (its own
// CHECK constraints, collations, expression indexes ...) is not rebuilt at all. Renaming a table uses SQLite's own
// ALTER TABLE RENAME, so foreign keys, views and triggers elsewhere follow the new name.

import type { DbValue } from '../backend/vdbApi';
import { isUserTable, type SqlRunner, type VdbFile } from '../db/vdbFile';
import {
  autoNumberTriggerName, autoNumberTriggerSql, createAllSql, createIndexesSql, createTableSql, declMatches, declType,
  inferField, indexSqlName, q, rowidField, validateTableDef,
} from './ddl';
import { relationshipsUsing, renameFieldsInRelationships, renameTableInRelationships } from './relationships';
import { TEXT_SIZE_DEFAULT, normalizeField, primaryKey, type DatasheetLayout, type FieldDef, type IndexDef, type TableDef } from './types';

/** What vdb_tabledefs keeps per table (the structure comes from SQLite). */
interface StoredMeta {
  fields: FieldDef[];
  primaryKeyName?: string;
  description?: string;
  validationRule?: string;
  validationText?: string;
  datasheet?: DatasheetLayout;
}

/** A foreign key as PRAGMA foreign_key_list reports it (one entry per key, columns in order). */
export interface ForeignKey { parent: string; from: string[]; to: (string | null)[]; onUpdate: string; onDelete: string }

/** Thrown by `alter` when the change would lose data and `force` was not given; `warnings` say what would be lost. */
export class DataLossError extends Error {
  constructor(readonly warnings: string[]) {
    super(`Some data may be lost:\n${warnings.join('\n')}`);
  }
}

/** A failure the user can fix ("3022|..." style message, like every database error). */
const fail = (n: number, msg: string): Error => new Error(`${n}|${msg}`);

const TMP_PREFIX = 'vdb_tmp_';
const lc = (s: string) => s.toLowerCase();
const tmpName = () => `${TMP_PREFIX}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function stripTransient(f: FieldDef): FieldDef {
  const { sourceName: _drop, ...rest } = f;
  void _drop;
  return rest;
}

/** A SQL default as it reads in a Default Value box ('abc' -> "abc", 12 -> 12). */
function defaultFromSql(dflt: DbValue): string | undefined {
  if (dflt === null || typeof dflt !== 'string') return undefined;
  const m = /^'((?:[^']|'')*)'$/.exec(dflt);
  if (m) return `"${m[1].replace(/''/g, "'").replace(/"/g, '""')}"`;
  if (/^[-+]?\d+(\.\d+)?$/.test(dflt)) return dflt;
  if (/date\('now'/i.test(dflt)) return 'Date()';
  if (/datetime\('now'/i.test(dflt) || /CURRENT_TIMESTAMP/i.test(dflt)) return 'Now()';
  if (/time\('now'/i.test(dflt)) return 'Time()';
  return undefined;
}

/** "a is not null and b is not null": an Ignore Nulls index's WHERE, normalised for comparing. */
const ignoreNullsWhere = (cols: string[]) => cols.map(c => `${c} is not null`).join(' and ');
const normSql = (s: string) => s.replace(/["`[\]]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

interface SqliteIndex {
  sqlName: string; origin: string; unique: boolean; partial: boolean; ignoreNulls: boolean; expression: boolean;
  collated: boolean; fields: { name: string; descending?: boolean }[];
}

export class SchemaStore {
  constructor(private readonly db: VdbFile) {}

  /** The user's tables, sorted by name. */
  tableNames(): Promise<string[]> { return this.db.tables(); }

  /** True when `name` is taken by a table or a query (they share one set of names); `except` is the object being renamed. */
  async nameTaken(name: string, except?: string): Promise<boolean> {
    if (except && lc(except) === lc(name)) return false;
    if ((await this.db.tables()).some(t => lc(t) === lc(name))) return true;
    return (await this.db.getObject('query', name)) !== null;
  }

  async get(name: string): Promise<TableDef | null> {
    return this.read(this.db, name);
  }

  /** `get` through `run` (inside a transaction). */
  getWith(run: SqlRunner, name: string): Promise<TableDef | null> { return this.read(run, name); }

  /** The foreign keys of `table` through `run`. */
  foreignKeysWith(run: SqlRunner, table: string): Promise<ForeignKey[]> { return this.foreignKeys(run, table); }

  /** The TableDef of `name` through `run` (the database, or inside a transaction). */
  private async read(run: SqlRunner, name: string): Promise<TableDef | null> {
    const t = await run.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? COLLATE NOCASE", [name]);
    if (!t.rows.length) return null;
    const table = String(t.rows[0][0]);
    if (!isUserTable(table)) return null;

    const meta = await this.meta(run, table);
    const metaField = new Map((meta?.fields ?? []).map(f => [lc(f.name), f]));
    const info = await run.query(`PRAGMA table_info(${q(table)})`);   // cid, name, type, notnull, dflt_value, pk
    const cols = info.rows.map(r => ({
      name: String(r[1]), decl: String(r[2] ?? ''), notNull: Number(r[3]) === 1, dflt: r[4], pk: Number(r[5]),
    }));
    const pkCols = cols.filter(c => c.pk > 0).sort((a, b) => a.pk - b.pk);
    const rowidCol = pkCols.length === 1 && pkCols[0].decl.toUpperCase() === 'INTEGER' ? pkCols[0].name : null;
    const trig = await run.query("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = ?", [autoNumberTriggerName(table)]);
    const hasAutoTrigger = trig.rows.length > 0;

    const fields: FieldDef[] = cols.map(c => {
      const m = metaField.get(lc(c.name));
      const isRowid = c.name === rowidCol;
      const isTriggerAuto = hasAutoTrigger && m?.type === 'autonumber' && c.decl.toUpperCase() === 'INTEGER';
      if (isRowid || isTriggerAuto) {
        return normalizeField({ ...(m ?? {}), name: c.name, type: 'autonumber' });
      }
      if (m && m.type !== 'autonumber' && declMatches(m, c.decl, false)) {
        const f: FieldDef = { ...m, name: c.name };
        if (c.notNull && m.type !== 'yesno') f.required = true; else delete f.required;
        return normalizeField(f);
      }
      // a type SQL changed (or a column SQL added): what the declared type says, keeping the descriptive properties
      const f = inferField(c.name, c.decl, { notNull: c.notNull });
      if (f.type === 'yesno') delete f.required;
      const d = defaultFromSql(c.dflt);
      if (d !== undefined && f.type !== 'yesno') f.defaultValue = d;
      if (m?.caption) f.caption = m.caption;
      if (m?.description) f.description = m.description;
      return normalizeField(f);
    });

    const indexes: IndexDef[] = [];
    if (pkCols.length) {
      indexes.push({ name: meta?.primaryKeyName ?? 'PrimaryKey', primary: true, unique: true, fields: pkCols.map(c => ({ name: c.name })) });
    }
    const prefix = lc(indexSqlName(table, ''));
    for (const ix of await this.sqliteIndexes(run, table)) {
      // an index on an expression, or a partial one other than Ignore Nulls: not something the Indexes window can show
      if (!ix.fields.length || ix.expression || (ix.partial && !ix.ignoreNulls)) continue;
      let display = lc(ix.sqlName).startsWith(prefix) ? ix.sqlName.slice(prefix.length) : ix.sqlName.replace(/\./g, '_');
      if (ix.origin === 'u') display = ix.fields.map(x => x.name).join('_');   // a UNIQUE constraint's automatic index
      const def: IndexDef = { name: display, fields: ix.fields };
      if (ix.unique) def.unique = true;
      if (ix.ignoreNulls) def.ignoreNulls = true;
      indexes.push(def);
    }
    // the primary key first, then by name (SQLite lists indexes newest first)
    indexes.sort((a, b) => Number(!!b.primary) - Number(!!a.primary) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

    const def: TableDef = { name: table, fields, indexes };
    if (meta?.description) def.description = meta.description;
    if (meta?.validationRule) def.validationRule = meta.validationRule;
    if (meta?.validationText) def.validationText = meta.validationText;
    if (meta?.datasheet) def.datasheet = meta.datasheet;
    return def;
  }

  /** The indexes SQLite has on `table` (not the primary key). */
  private async sqliteIndexes(run: SqlRunner, table: string): Promise<SqliteIndex[]> {
    const list = await run.query(`PRAGMA index_list(${q(table)})`);   // seq, name, unique, origin, partial
    const out: SqliteIndex[] = [];
    for (const r of list.rows) {
      const sqlName = String(r[1]), origin = String(r[3]);
      if (origin === 'pk') continue;
      const xinfo = await run.query(`PRAGMA index_xinfo(${q(sqlName)})`);   // seqno, cid, name, desc, coll, key
      const keys = xinfo.rows.filter(x => Number(x[5]) === 1);
      const fields = keys.filter(x => x[2] !== null).map(x => ({ name: String(x[2]), ...(Number(x[3]) ? { descending: true } : {}) }));
      const partial = Number(r[4]) === 1;
      let ignoreNulls = false;
      if (partial) {
        const s = await run.query("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?", [sqlName]);
        const where = /\bWHERE\b([\s\S]*)$/i.exec(String(s.rows[0]?.[0] ?? ''))?.[1] ?? '';
        ignoreNulls = normSql(where) === normSql(ignoreNullsWhere(fields.map(f => f.name)));
      }
      out.push({
        sqlName, origin, unique: Number(r[2]) === 1, partial, ignoreNulls, fields,
        expression: keys.some(x => Number(x[1]) === -2),
        collated: keys.some(x => String(x[4] ?? 'BINARY').toUpperCase() !== 'BINARY'),
      });
    }
    return out;
  }

  /** What in `table`'s SQL a rebuild could not reproduce (empty when it can be rebuilt safely). */
  private async rebuildBlockers(run: SqlRunner, table: string): Promise<string[]> {
    const out: string[] = [];
    const s = await run.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", [table]);
    // string literals (defaults) blanked, so a default of 'CHECK (' does not count
    const sql = String(s.rows[0]?.[0] ?? '').replace(/'(?:[^']|'')*'/g, "''");
    if (/\bWITHOUT\s+ROWID\b/i.test(sql)) out.push('WITHOUT ROWID');
    const checks = (sql.match(/\bCHECK\s*\(/gi) ?? []).length;
    const ours = (sql.match(/CONSTRAINT\s+"vdb[ft]\.(?:[^"]|"")*"\s+CHECK\s*\(/gi) ?? []).length;
    if (checks > ours) out.push('CHECK constraints of its own');
    if (/\bCOLLATE\b/i.test(sql)) out.push('column collations');
    const x = await run.query(`PRAGMA table_xinfo(${q(table)})`);   // cid, name, type, notnull, dflt_value, pk, hidden
    if (x.rows.some(r => Number(r[6]) !== 0)) out.push('generated columns');
    for (const ix of await this.sqliteIndexes(run, table)) {
      if (ix.expression) out.push(`an index on an expression ('${ix.sqlName}')`);
      else if (ix.partial && !ix.ignoreNulls) out.push(`a partial index ('${ix.sqlName}')`);
      else if (ix.collated) out.push(`an index with a collation ('${ix.sqlName}')`);
    }
    return out;
  }

  private async foreignKeys(run: SqlRunner, table: string): Promise<ForeignKey[]> {
    const r = await run.query(`PRAGMA foreign_key_list(${q(table)})`);   // id, seq, table, from, to, on_update, on_delete, match
    const byId = new Map<number, ForeignKey>();
    for (const row of [...r.rows].sort((a, b) => Number(a[0]) - Number(b[0]) || Number(a[1]) - Number(b[1]))) {
      const id = Number(row[0]);
      let fk = byId.get(id);
      if (!fk) byId.set(id, fk = { parent: String(row[2]), from: [], to: [], onUpdate: String(row[5]), onDelete: String(row[6]) });
      fk.from.push(String(row[3]));
      fk.to.push(row[4] === null ? null : String(row[4]));
    }
    return [...byId.values()];
  }

  /** The foreign keys of other tables that point at `table`. */
  private async childKeys(run: SqlRunner, table: string): Promise<{ child: string; fk: ForeignKey }[]> {
    const out: { child: string; fk: ForeignKey }[] = [];
    const r = await run.query("SELECT name FROM sqlite_master WHERE type = 'table'");
    for (const row of r.rows) {
      const child = String(row[0]);
      if (lc(child) === lc(table) || !isUserTable(child)) continue;
      for (const fk of await this.foreignKeys(run, child)) if (lc(fk.parent) === lc(table)) out.push({ child, fk });
    }
    return out;
  }

  private async meta(run: SqlRunner, table: string): Promise<StoredMeta | null> {
    const r = await run.query('SELECT def FROM vdb_tabledefs WHERE name = ?', [table]);
    if (!r.rows.length) return null;
    try {
      return JSON.parse(String(r.rows[0][0])) as StoredMeta;
    } catch {
      return null;
    }
  }

  private async saveMeta(run: SqlRunner, t: TableDef): Promise<void> {
    const meta: StoredMeta = { fields: t.fields.map(f => stripTransient(normalizeField(f))) };
    const pk = primaryKey(t);
    if (pk && pk.name !== 'PrimaryKey') meta.primaryKeyName = pk.name;
    if (t.description) meta.description = t.description;
    if (t.validationRule) meta.validationRule = t.validationRule;
    if (t.validationText) meta.validationText = t.validationText;
    if (t.datasheet && (t.datasheet.hidden?.length || t.datasheet.frozen?.length || Object.keys(t.datasheet.widths ?? {}).length)) meta.datasheet = t.datasheet;
    await run.execute(
      'INSERT INTO vdb_tabledefs (name, def, modified) VALUES (?, ?, ?) ON CONFLICT (name) DO UPDATE SET name = excluded.name, def = excluded.def, modified = excluded.modified',
      [t.name, JSON.stringify(meta), new Date().toISOString()]);
  }

  /** Saves `t`'s descriptive properties only (Caption, Format, Description ...: nothing that changes the SQL). */
  async saveProperties(t: TableDef): Promise<void> {
    await this.db.transaction(async tx => {
      const cur = await this.read(tx, t.name);
      if (!cur) throw fail(3011, `The table '${t.name}' does not exist.`);
      if (!sameStructure(cur, { ...t, name: cur.name })) throw new Error('This change needs the table to be rebuilt: use alter().');
      await this.saveMeta(tx, { ...t, name: cur.name, datasheet: t.datasheet ?? cur.datasheet });
    });
  }

  /** Saves how the Datasheet view shows `table` (widths, hidden and frozen columns); nothing else changes. */
  async saveDatasheetLayout(table: string, layout: DatasheetLayout): Promise<void> {
    await this.db.transaction(async tx => {
      const cur = await this.read(tx, table);
      if (!cur) throw fail(3011, `The table '${table}' does not exist.`);
      await this.saveMeta(tx, { ...cur, datasheet: layout });
    });
  }

  /** Makes a new table. */
  async create(t: TableDef): Promise<void> {
    const def = cleanDef(t);
    const errs = validateTableDef(def);
    if (errs.length) throw fail(3010, errs.join('\n'));
    if (await this.nameTaken(def.name)) throw fail(3010, `An object named '${def.name}' already exists.`);
    await this.db.transaction(async tx => {
      for (const sql of createAllSql(def)) await tx.execute(sql);
      await this.saveMeta(tx, def);
    });
  }

  async drop(name: string): Promise<void> {
    if (!isUserTable(name)) throw fail(3011, `The table '${name}' does not exist.`);
    await this.db.transaction(async tx => {
      const related = (await this.foreignKeys(tx, name)).length || (await this.childKeys(tx, name)).length || (await relationshipsUsing(tx, name)).length;
      if (related) throw fail(3303, `You can't delete the table '${name}': it is part of one or more relationships. Delete them in the Relationships window first.`);
      await tx.execute(`DROP TABLE ${q(name)}`);
      await tx.execute('DELETE FROM vdb_tabledefs WHERE name = ?', [name]);
    });
  }

  /** Renames a table, keeping its data and properties; foreign keys, views and triggers that name it follow. */
  async rename(from: string, to: string): Promise<void> {
    const errs = validateTableDef({ name: to, fields: [{ name: 'x', type: 'text' }], indexes: [] });
    if (errs.length) throw fail(3010, errs.join('\n'));
    if (await this.nameTaken(to, from)) throw fail(3010, `An object named '${to}' already exists.`);
    await this.db.transaction(async tx => {
      const cur = await this.read(tx, from);
      if (!cur) throw fail(3011, `The table '${from}' does not exist.`);
      await this.renameIn(tx, cur, to);
    });
  }

  /** ALTER TABLE RENAME (references elsewhere follow), then VibeDB's own indexes and trigger get matching names again. */
  private async renameIn(run: SqlRunner, cur: TableDef, to: string): Promise<void> {
    if (cur.name === to) return;
    const from = cur.name;
    await run.execute('PRAGMA legacy_alter_table=OFF');
    if (lc(from) === lc(to)) {
      const tmp = tmpName();   // SQLite will not rename to a name that differs only in case
      await run.execute(`ALTER TABLE ${q(from)} RENAME TO ${q(tmp)}`);
      await run.execute(`ALTER TABLE ${q(tmp)} RENAME TO ${q(to)}`);
    } else {
      await run.execute(`ALTER TABLE ${q(from)} RENAME TO ${q(to)}`);
    }
    const renamed: TableDef = { ...cur, name: to };
    const prefix = lc(indexSqlName(from, ''));
    const list = await run.query(`PRAGMA index_list(${q(to)})`);
    const ours = list.rows.map(r => String(r[1])).filter(n => lc(n).startsWith(prefix));
    for (const n of ours) await run.execute(`DROP INDEX ${q(n)}`);
    const recreate = new Set(ours.map(n => lc(n.slice(prefix.length))));
    const indexes = cur.indexes.filter(ix => !ix.primary && recreate.has(lc(ix.name)));
    for (const sql of createIndexesSql({ ...renamed, indexes })) await run.execute(sql);
    const trig = await run.query("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = ?", [autoNumberTriggerName(from)]);
    if (trig.rows.length) {
      await run.execute(`DROP TRIGGER ${q(autoNumberTriggerName(from))}`);
      const sql = autoNumberTriggerSql(renamed);
      if (sql) await run.execute(sql);
    }
    if (lc(from) !== lc(to)) await run.execute('DELETE FROM vdb_tabledefs WHERE name = ?', [to]);
    await run.execute('UPDATE vdb_tabledefs SET name = ? WHERE name = ?', [to, from]);
    await renameTableInRelationships(run, from, to);
  }

  /**
   * What changing table `name` into `next` would lose (empty when nothing). Fields map to the current columns by
   * `sourceName`; a field without one takes the column of the same name, and `sourceName: ''` marks a field as new.
   */
  async planAlter(name: string, next: TableDef): Promise<string[]> {
    const cur = await this.get(name);
    if (!cur) throw fail(3011, `The table '${name}' does not exist.`);
    return this.lossWarnings(this.db, cur, cleanDef(next, cur));
  }

  /** Changes the design of table `name` to `next`, rebuilding it. Throws DataLossError unless `force` when data would be lost. */
  async alter(name: string, next: TableDef, o: { force?: boolean } = {}): Promise<void> {
    const cur0 = await this.get(name);
    if (!cur0) throw fail(3011, `The table '${name}' does not exist.`);
    const def = cleanDef(next, cur0);
    const errs = validateTableDef(def);
    if (errs.length) throw fail(3010, errs.join('\n'));
    if (await this.nameTaken(def.name, cur0.name)) throw fail(3010, `An object named '${def.name}' already exists.`);

    await this.db.transaction(async tx => {
      let cur = await this.read(tx, name);
      if (!cur) throw fail(3011, `The table '${name}' does not exist.`);
      if (cur.name !== def.name) {
        await this.renameIn(tx, cur, def.name);
        cur = (await this.read(tx, def.name))!;
      }
      // fields that other tables' foreign keys point at are renamed in place first: SQLite then updates those keys too
      const renames = fieldRenames(cur, def);
      if (await this.renameReferencedColumns(tx, cur, def)) cur = (await this.read(tx, cur.name))!;
      const c = cur;
      const gone = new Set(c.fields.filter(f => !def.fields.some(x => sourceOf(x, c) === f)).map(f => lc(f.name)));
      const usedBy = gone.size ? await relationshipsUsing(tx, c.name, gone) : [];
      if (usedBy.length) throw fail(3303, `A field you deleted is part of the relationship '${usedBy[0].name}'. Delete the relationship in the Relationships window first.`);
      await renameFieldsInRelationships(tx, c.name, renames);
      const identity = def.fields.length === c.fields.length && def.fields.every((f, i) => sourceOf(f, c) === c.fields[i]);
      if (identity && sameStructure(c, def)) {
        await this.saveMeta(tx, def);   // only properties changed (or only the name)
        return;
      }

      const blockers = await this.rebuildBlockers(tx, c.name);
      if (blockers.length) {
        throw fail(3010, `VibeDB cannot change the design of '${c.name}' because its SQL uses ${blockers.join(', ')}. Change it with SQL instead.`);
      }
      const fks = await this.carriedForeignKeys(tx, c, def);
      await this.checkChildKeys(tx, c, def);
      const warnings = await this.lossWarnings(tx, c, def);
      if (warnings.length && !o.force) throw new DataLossError(warnings);
      await this.requiredCheck(tx, c, def);
      await this.rebuild(tx, c, def, fks);
    }, { foreignKeysOff: true });
  }

  /** Renames columns that other tables' foreign keys reference (ALTER TABLE RENAME COLUMN rewrites those keys). */
  private async renameReferencedColumns(tx: SqlRunner, cur: TableDef, def: TableDef): Promise<boolean> {
    const referenced = new Set((await this.childKeys(tx, cur.name)).flatMap(c => c.fk.to.filter((x): x is string => x !== null)).map(lc));
    let any = false;
    for (const f of def.fields) {
      const src = sourceOf(f, cur);
      if (!src || lc(src.name) === lc(f.name) || !referenced.has(lc(src.name))) continue;
      if (cur.fields.some(x => lc(x.name) === lc(f.name))) continue;   // the name is still another column's: checkChildKeys refuses
      await tx.execute('PRAGMA legacy_alter_table=OFF');
      await tx.execute(`ALTER TABLE ${q(cur.name)} RENAME COLUMN ${q(src.name)} TO ${q(f.name)}`);
      f.sourceName = f.name;
      any = true;
    }
    return any;
  }

  /**
   * Rebuilds `table` unchanged except for its foreign keys, which become `fks` (the Relationships window's enforced
   * relationships). Inside a transaction with foreign keys off; existing records that break a new key are refused.
   */
  async rebuildWithKeys(tx: SqlRunner, table: string, fks: ForeignKey[]): Promise<void> {
    const cur = await this.read(tx, table);
    if (!cur) throw fail(3011, `The table '${table}' does not exist.`);
    const blockers = await this.rebuildBlockers(tx, cur.name);
    if (blockers.length) throw fail(3010, `VibeDB cannot change the keys of '${cur.name}' because its SQL uses ${blockers.join(', ')}. Change it with SQL instead.`);
    const def: TableDef = { ...cur, fields: cur.fields.map(f => ({ ...f, sourceName: f.name })) };
    await this.rebuild(tx, cur, def, fks.map(foreignKeySql));
  }

  /** The rebuild itself (inside alter's transaction, foreign keys off). */
  private async rebuild(tx: SqlRunner, cur: TableDef, def: TableDef, fks: string[]): Promise<void> {
    const tmp = tmpName();
    const triggers = await tx.query(
      "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ? COLLATE NOCASE AND name <> ?",
      [cur.name, autoNumberTriggerName(cur.name)]);
    const seq = await tx.query('SELECT seq FROM sqlite_sequence WHERE name = ?', [cur.name]).catch(() => ({ rows: [] as DbValue[][] }));
    const children = [...new Set((await this.childKeys(tx, cur.name)).map(c => c.child))];
    try {
      // legacy rename: views and triggers elsewhere that name the old table are not re-parsed (the new table takes its name)
      await tx.execute('PRAGMA legacy_alter_table=ON');
      try {
        await tx.execute(createTableSql(def, tmp, fks));
        const pairs = def.fields.map(f => ({ f, from: sourceOf(f, cur) })).filter(p => p.from);
        if (pairs.length) {
          await tx.execute(`INSERT INTO ${q(tmp)} (${pairs.map(p => q(p.f.name)).join(', ')}) ` +
            `SELECT ${pairs.map(p => convertSql(p.from!, p.f)).join(', ')} FROM ${q(cur.name)}`);
        }
        await tx.execute(`DROP TABLE ${q(cur.name)}`);
        await tx.execute(`ALTER TABLE ${q(tmp)} RENAME TO ${q(def.name)}`);
      } finally {
        await tx.execute('PRAGMA legacy_alter_table=OFF');
      }
      for (const sql of createAllSql(def).slice(1)) await tx.execute(sql);
      // a non-key AutoNumber: records the conversion left without a number get the next ones
      const auto = def.fields.find(f => f.type === 'autonumber');
      if (auto && auto !== rowidField(def)) {
        const t = q(def.name), a = q(auto.name);
        await tx.execute(`UPDATE ${t} SET ${a} = m.n FROM (SELECT rowid AS rid, (SELECT IFNULL(MAX(${a}), 0) FROM ${t}) + ` +
          `ROW_NUMBER() OVER (ORDER BY rowid) AS n FROM ${t} WHERE ${a} IS NULL) AS m WHERE ${t}.rowid = m.rid`);
      }
      for (const row of triggers.rows) await tx.execute(String(row[0]));   // the table's own triggers
      if (seq.rows.length && rowidField(def)) {
        await tx.execute('UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = ?', [seq.rows[0][0], def.name]);
      }
      for (const t of [def.name, ...children]) {
        const bad = await tx.query(`PRAGMA foreign_key_check(${q(t)})`);
        if (bad.rows.length) {
          throw fail(3201, `The change would leave ${bad.rows.length} record(s) in '${String(bad.rows[0][0])}' without a related record in '${String(bad.rows[0][2])}'.`);
        }
      }
      await this.saveMeta(tx, def);
    } catch (e) {
      // SQLite's messages name the temporary table ("UNIQUE constraint failed: vdb_tmp_x.ID"): say the real name
      if (e instanceof Error && e.message.includes(tmp)) e.message = e.message.split(tmp).join(def.name);
      // a rule the existing records break (the classic engine asks to test the data against the new rule: here it is refused)
      const rule = e instanceof Error ? /CHECK constraint failed:\s*(vdbf\.(.+)|vdbt\.rule)$/i.exec(e.message) : null;
      if (rule) {
        const f = def.fields.find(x => lc(x.name) === lc(rule[2] ?? ''));
        const what = rule[2] ? `the field '${f?.name ?? rule[2]}'` : `the table '${def.name}'`;
        const text = rule[2] ? f?.validationRule : def.validationRule;
        throw fail(3317, `Existing data violates the validation rule${text ? ` '${text}'` : ''} of ${what}. ` +
          'Correct or delete the records that break it, or change the rule, and try again.');
      }
      throw e;
    }
  }

  /** The table's foreign keys, rewritten for the new design (one on a deleted field is refused, as the classic engine does). */
  private async carriedForeignKeys(run: SqlRunner, cur: TableDef, def: TableDef): Promise<string[]> {
    const newName = (old: string) => def.fields.find(f => sourceOf(f, cur) && lc(sourceOf(f, cur)!.name) === lc(old))?.name;
    const out: string[] = [];
    for (const fk of await this.foreignKeys(run, cur.name)) {
      const from = fk.from.map(c => {
        const n = newName(c);
        if (!n) throw fail(3303, `The field '${c}' is part of a relationship with '${fk.parent}'. Delete the relationship first.`);
        return n;
      });
      const self = lc(fk.parent) === lc(cur.name);
      const to = fk.to.map(c => (c === null ? null : self ? newName(c) ?? c : c));
      out.push(foreignKeySql({ ...fk, from, to, parent: self ? def.name : fk.parent }));
    }
    return out;
  }

  /** Other tables' keys that point at a field of this table which is deleted or renamed: refused (they would break). */
  private async checkChildKeys(run: SqlRunner, cur: TableDef, def: TableDef): Promise<void> {
    const kept = (old: string) => def.fields.some(f => {
      const s = sourceOf(f, cur);
      return s && lc(s.name) === lc(old) && lc(f.name) === lc(old);
    });
    for (const { child, fk } of await this.childKeys(run, cur.name)) {
      // a key without columns points at the primary key, whatever its fields are called
      const cols = fk.to.filter((c): c is string => c !== null);
      for (const c of cols) {
        if (!kept(c)) throw fail(3303, `The field '${c}' is part of a relationship with '${child}'. Delete the relationship first.`);
      }
    }
  }

  /** Removes tables a rebuild left behind when the app was stopped in the middle of one (never committed, but just in case). */
  async cleanup(): Promise<void> {
    const r = await this.db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'vdb\\_tmp\\_%' ESCAPE '\\'");
    for (const row of r.rows) await this.db.execute(`DROP TABLE ${q(String(row[0]))}`);
  }

  private async lossWarnings(run: SqlRunner, cur: TableDef, next: TableDef): Promise<string[]> {
    const warnings: string[] = [];
    const count = async (where: string): Promise<number> => {
      const r = await run.query(`SELECT COUNT(*) FROM ${q(cur.name)} WHERE ${where}`);
      return Number(r.rows[0][0]);
    };
    const s = (n: number) => (n === 1 ? '' : 's');
    const used = new Set(next.fields.map(f => sourceOf(f, cur)?.name.toLowerCase()).filter(Boolean));
    for (const f of cur.fields) {
      if (used.has(lc(f.name))) continue;
      const n = await count(`${q(f.name)} IS NOT NULL`);
      if (n) warnings.push(`The data in the deleted field '${f.name}' (${n} record${s(n)}) will be lost.`);
    }
    for (const f of next.fields) {
      const from = sourceOf(f, cur);
      if (!from) continue;
      const c = q(from.name);
      const size = f.size ?? TEXT_SIZE_DEFAULT;
      if (f.type === 'text' && (from.type !== 'text' || (from.size ?? TEXT_SIZE_DEFAULT) > size)) {
        const n = await count(`length(CAST(${c} AS TEXT)) > ${size}`);
        if (n) warnings.push(`${n} value${s(n)} in '${f.name}' will be cut to ${size} characters.`);
      }
      const conv = convertSql(from, f);
      if (conv !== c) {
        const n = await count(`${c} IS NOT NULL AND ${c} <> '' AND (${conv}) IS NULL`);
        if (n) warnings.push(`${n} value${s(n)} in '${f.name}' cannot be converted to ${declType(f)} and will be deleted.`);
      }
    }
    return warnings;
  }

  /** A field made Required while records have no value in it: the classic engine refuses that too. */
  private async requiredCheck(run: SqlRunner, cur: TableDef, next: TableDef): Promise<void> {
    for (const f of next.fields) {
      if (!f.required) continue;
      const from = sourceOf(f, cur);
      if (!from) {
        const r = await run.query(`SELECT COUNT(*) FROM ${q(cur.name)}`);
        if (Number(r.rows[0][0]) && f.defaultValue === undefined) {
          throw fail(3314, `The new field '${f.name}' is Required, but existing records have no value for it. Give it a Default Value first.`);
        }
        continue;
      }
      const r = await run.query(`SELECT COUNT(*) FROM ${q(cur.name)} WHERE (${convertSql(from, f)}) IS NULL`);
      const n = Number(r.rows[0][0]);
      if (n) throw fail(3314, `${n} record${n === 1 ? ' has' : 's have'} no value in '${f.name}', which would now be Required.`);
    }
  }
}

/** The FOREIGN KEY clause of `fk`. */
function foreignKeySql(fk: ForeignKey): string {
  const toSql = fk.to.every(c => c === null) ? '' : ` (${fk.to.map(c => q(c!)).join(', ')})`;
  const act = (what: string, a: string) => (a && a.toUpperCase() !== 'NO ACTION' ? ` ON ${what} ${a.toUpperCase()}` : '');
  return `FOREIGN KEY (${fk.from.map(q).join(', ')}) REFERENCES ${q(fk.parent)}${toSql}${act('UPDATE', fk.onUpdate)}${act('DELETE', fk.onDelete)}`;
}

/** Fields of `cur` that `def` renames: lower-case old name -> new name. */
function fieldRenames(cur: TableDef, def: TableDef): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of def.fields) {
    const src = sourceOf(f, cur);
    if (src && src.name !== f.name) out.set(lc(src.name), f.name);
  }
  return out;
}

/** The field of `cur` that `f` takes its data from (see planAlter). */
function sourceOf(f: FieldDef, cur: TableDef): FieldDef | undefined {
  if (f.sourceName === '') return undefined;
  const name = lc(f.sourceName ?? f.name);
  return cur.fields.find(x => lc(x.name) === name);
}

/** `t` normalised: field properties that do not fit their type removed, and indexes following renamed fields. */
function cleanDef(t: TableDef, cur?: TableDef): TableDef {
  const fields = t.fields.map(f => normalizeField(f));
  const renamed = new Map<string, string>();
  if (cur) for (const f of t.fields) if (f.sourceName && lc(f.sourceName) !== lc(f.name)) renamed.set(lc(f.sourceName), f.name);
  const names = new Set(fields.map(f => lc(f.name)));
  const indexes = t.indexes.map(ix => ({
    ...ix, fields: ix.fields.map(x => ({ ...x, name: names.has(lc(x.name)) ? x.name : renamed.get(lc(x.name)) ?? x.name })),
  }));
  return { ...t, fields, indexes, ...datasheetOf(t, cur, renamed, names) };
}

/** The Datasheet layout carried over to the altered table (the design view does not edit it): fields renamed or deleted followed. */
function datasheetOf(t: TableDef, cur: TableDef | undefined, renamed: Map<string, string>, names: Set<string>): { datasheet?: DatasheetLayout } {
  const src = t.datasheet ?? cur?.datasheet;
  if (!src) return {};
  const map = (n: string): string | undefined => {
    if (names.has(lc(n))) return n;
    const r = renamed.get(lc(n));
    return r !== undefined && names.has(lc(r)) ? r : undefined;
  };
  const out: DatasheetLayout = {};
  if (src.widths) out.widths = Object.fromEntries(Object.entries(src.widths).flatMap(([k, v]) => { const n = map(k); return n === undefined ? [] : [[n, v]]; }));
  if (src.hidden) out.hidden = src.hidden.map(map).filter((n): n is string => n !== undefined);
  if (src.frozen) out.frozen = src.frozen.map(map).filter((n): n is string => n !== undefined);
  return { datasheet: out };
}

/** True when `a` and `b` make the same SQL (so only descriptive properties differ). */
function sameStructure(a: TableDef, b: TableDef): boolean {
  const sql = (t: TableDef) => createAllSql({ ...t, fields: t.fields.map(stripTransient) }).join(';\n');
  return sql(a) === sql({ ...b, name: a.name });
}

/** Text that is a plain number: an optional sign, digits and at most one decimal point ("555-1234" and "2020-01-05" are not). */
function numericText(c: string): string {
  const t = `trim(${c})`;
  const s = `(CASE WHEN substr(${t}, 1, 1) IN ('+', '-') THEN substr(${t}, 2) ELSE ${t} END)`;
  return `(${s} <> '' AND ${s} NOT GLOB '*[^0-9.]*' AND ${s} GLOB '*[0-9]*' AND length(${s}) - length(replace(${s}, '.', '')) <= 1)`;
}

/** The value of `from` (a column of the current table) converted for `to`; null where it cannot be. */
export function convertSql(from: FieldDef, to: FieldDef): string {
  const c = q(from.name);
  const same = declType(normalizeField(from)) === declType(normalizeField(to)) && from.type === to.type;
  if (same) return c;
  const isNum = (f: FieldDef) => ['number', 'currency', 'autonumber'].includes(f.type);
  // a number from anything: numbers stay, numeric text converts, the rest is lost
  const asReal = from.type === 'yesno' ? `(CASE WHEN ${c} THEN -1 ELSE 0 END)`
    : isNum(from) ? c
    : from.type === 'datetime'
      // a date is its day count since 1899-12-30 (the classic serial); a time alone is the fraction of a day
      ? `(CASE WHEN ${c} NOT LIKE '%-%' AND ${c} LIKE '%:%' THEN julianday('2000-01-01 ' || trim(${c})) - julianday('2000-01-01') ` +
        `ELSE julianday(${c}) - 2415018.5 END)`
    : from.type === 'ole' ? 'NULL'
    : `(CASE WHEN typeof(${c}) IN ('integer', 'real') THEN ${c} WHEN ${numericText(c)} THEN CAST(trim(${c}) AS REAL) END)`;
  const range = (v: string, lo: number, hi: number) => `(CASE WHEN ${v} BETWEEN ${lo} AND ${hi} THEN ${v} END)`;
  const yesNoText = `(CASE WHEN ${c} THEN 'Yes' ELSE 'No' END)`;
  switch (to.type) {
    case 'text': {
      const s = from.type === 'yesno' ? yesNoText : from.type === 'ole' ? 'NULL' : `CAST(${c} AS TEXT)`;
      return `substr(${s}, 1, ${to.size ?? TEXT_SIZE_DEFAULT})`;
    }
    case 'memo': case 'hyperlink':
      return from.type === 'yesno' ? yesNoText : from.type === 'ole' ? 'NULL' : `CAST(${c} AS TEXT)`;
    case 'number': {
      const s = to.numberSize ?? 'long';
      const int = `CAST(ROUND(${asReal}) AS INTEGER)`;
      if (s === 'byte') return range(int, 0, 255);
      if (s === 'integer') return range(int, -32768, 32767);
      if (s === 'long') return range(int, -2147483648, 2147483647);
      if (s === 'decimal') return `ROUND(${asReal}, ${to.scale ?? 0})`;
      return `CAST(${asReal} AS REAL)`;
    }
    case 'autonumber':
      return range(`CAST(ROUND(${asReal}) AS INTEGER)`, 1, 2147483647);
    case 'currency':
      return `ROUND(${asReal}, 4)`;
    case 'yesno':
      if (from.type === 'text' || from.type === 'memo' || from.type === 'hyperlink') {
        return `(CASE WHEN lower(trim(${c})) IN ('yes', 'true', 'on', '-1', '1') THEN 1 WHEN ${numericText(c)} THEN (CAST(trim(${c}) AS REAL) <> 0) ELSE 0 END)`;
      }
      return `(CASE WHEN ${c} IS NULL THEN 0 WHEN ${c} THEN 1 ELSE 0 END)`;
    case 'datetime': {
      if (isNum(from)) return `(CASE WHEN ${c} = CAST(${c} AS INTEGER) THEN date(${c} + 2415018.5) ELSE datetime(${c} + 2415018.5) END)`;
      if (from.type === 'yesno' || from.type === 'ole') return 'NULL';
      const t = `trim(${c})`;
      return `(CASE WHEN ${t} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*' AND date(${t}) IS NOT NULL THEN ${t} ` +
        `WHEN ${t} GLOB '[0-9]*:[0-9][0-9]*' AND ${t} NOT GLOB '*-*' AND time(${t}) IS NOT NULL THEN ${t} END)`;
    }
    case 'ole':
      return `(CASE WHEN typeof(${c}) = 'blob' THEN ${c} END)`;
  }
}
