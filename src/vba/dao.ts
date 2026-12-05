// CurrentDb as a program sees it: a DAO Database on the open .vdb whose SQL is Jet SQL (translated by src/query/jetSql.ts,
// saved queries inlined, #dates#, Like "A*", IIf ...), with TableDefs, QueryDefs (SQL get/set saves the query, Parameters,
// Execute, OpenRecordset, CreateQueryDef, Delete) and Relations (read-only).
//
// Statements run on the program's own connection (VibeBasic's DbConnection), so they share its transactions; the saved
// objects (table designs, queries, relationships) are read through the designer's stores. Collections are read when code
// asks for them (`CurrentDb.TableDefs` is a snapshot of that moment), as DAO's are until Refresh.

import type { VBObject } from '@vb/lang/host';
import { VBRuntimeError } from '@vb/lang/errors';
import { Empty, EmptyT, Null, isObject, toNumber, toStr, type VBValue } from '@vb/lang/values';
import type { DbConnection } from '@vb/run/data/dbSession';
import { dbError } from '@vb/run/data/dbSession';
import { RecordsetObject } from '@vb/run/data/recordset';
import type { DbValue } from '@vb/backend/backend';
import type { VdbFile } from '../db/vdbFile';
import { translate, queryTypeOf, type Translation } from '../query/jetSql';
import type { QueryStore } from '../query/queryStore';
import type { QueryType } from '../query/queryTypes';
import type { SchemaStore } from '../schema/schemaStore';
import type { FieldDef, TableDef } from '../schema/types';
import { RelationshipStore } from '../schema/relationships';
import { dbValueOfVb } from './values';

const lc = (s: string) => s.toLowerCase();
const given = (v: VBValue | undefined): v is VBValue => v !== undefined && !(v instanceof EmptyT);
const plain = (v: VBValue): VBValue => (isObject(v) && v.defaultMember !== undefined ? v.getMember(v.defaultMember, []) : v);
const quote = (s: string) => `"${s.replace(/"/g, '""')}"`;
const ROWS = /^\s*(select|with|values|pragma|transform|parameters)\b/i;

export const dbFailOnError = 128;
const DB_QTYPE: Record<QueryType, number> = { select: 0, crosstab: 16, delete: 32, update: 48, append: 64, maketable: 80, union: 128 };

/** The database a program's Jet SQL runs against. */
export interface JetContext {
  /** The program's connection to the .vdb. */
  conn: DbConnection;
  /** The designer's stores: saved queries and table designs (absent: SQL is translated without saved queries). */
  vdb?: VdbFile;
  schema?: SchemaStore;
  queries?: QueryStore;
}

/** A Jet statement translated for SQLite, with its parameter names in ?N order. */
export interface PreparedJet { t: Translation; params: string[] }

/** Translates `jet` (saved queries inlined; parameters found when the stores are there). Errors become VB errors. */
export async function prepareJet(ctx: JetContext, jet: string, self?: string): Promise<PreparedJet> {
  try {
    if (ctx.queries) {
      const p = await ctx.queries.prepare(jet, self ? { self } : {});
      return { t: p.translation, params: p.params };
    }
    const t = translate(jet);
    return { t, params: t.declared ?? [] };
  } catch (e) {
    throw dbError(e, 3075);
  }
}

/** Too few parameters (a query with parameters run without values). */
const tooFew = (n: number) => new VBRuntimeError(3061, `Too few parameters. Expected ${n}.`);

/** The saved query named `name` (any case), or null. */
async function savedQuery(ctx: JetContext, name: string): Promise<{ name: string; sql: string } | null> {
  const n = name.trim().replace(/^\[(.*)\]$/, '$1');
  if (!ctx.queries || !n || n.length > 64 || /[;\n]/.test(n)) return null;
  return ctx.queries.get(n);
}

async function isTable(ctx: JetContext, name: string): Promise<boolean> {
  const n = name.trim().replace(/^\[(.*)\]$/, '$1');
  if (!n || n.length > 64 || /[;(\n]/.test(n)) return false;
  const r = await ctx.conn.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? COLLATE NOCASE", [n]);
  return r.rows.length > 0;
}

/**
 * Runs an action statement (Execute, RunSQL, an action query). Make-table: the table must not exist (3010) unless
 * `replace`. Returns the rows affected.
 */
export async function executeJet(ctx: JetContext, p: PreparedJet, values: DbValue[], o: { failOnError?: boolean; replace?: boolean } = {}): Promise<number> {
  const t = p.t;
  if (t.kind === 'select' || t.kind === 'union' || t.kind === 'crosstab') throw new VBRuntimeError(3065, 'Cannot execute a select query.');
  if (values.length < p.params.length) throw tooFew(p.params.length - values.length);
  const conn = ctx.conn;
  const run = async (): Promise<number> => {
    if (t.kind === 'maketable') {
      const target = t.target!;
      if (await isTable(ctx, target)) {
        if (!o.replace) throw new VBRuntimeError(3010, `Table '${target}' already exists.`);
        await conn.execute(`DROP TABLE ${quote(target)}`);
      }
      await conn.execute(`CREATE TABLE ${quote(target)} AS ${t.sql}`, values);
      const n = await conn.query(`SELECT COUNT(*) FROM ${quote(target)}`);
      return Number(n.rows[0]?.[0] ?? 0);
    }
    return (await conn.execute(t.sql, values)).rowsAffected;
  };
  if (!o.failOnError) return run();
  await conn.transaction('begin');
  try {
    const n = await run();
    await conn.transaction('commit');
    return n;
  } catch (e) {
    await conn.transaction('rollback').catch(() => 0);
    throw e;
  }
}

/** A DAO Recordset over a table, a saved query or Jet SQL. */
export async function openJetRecordset(ctx: JetContext, source: string, type: number, values?: DbValue[], self?: string): Promise<RecordsetObject> {
  const readOnly = type === 4 || type === 8;
  const src = source.trim();
  if (!ROWS.test(src) && await isTable(ctx, src)) {
    return RecordsetObject.open(ctx.conn, src.replace(/^\[(.*)\]$/, '$1'), { flavor: 'dao', readOnly });
  }
  let jet = src, name = self;
  if (!ROWS.test(src)) {
    const q = await savedQuery(ctx, src);
    if (!q) throw new VBRuntimeError(3078, `VibeDB cannot find the input table or query '${src}'. Make sure it exists and that its name is spelled correctly.`);
    jet = q.sql;
    name = q.name;
  }
  const p = await prepareJet(ctx, jet, name);
  const vals = values ?? [];
  if (vals.length < p.params.length) throw tooFew(p.params.length - vals.length);
  if (p.t.kind === 'crosstab') {
    const plan = p.t.crosstab!;
    let headings = plan.fixed;
    if (!headings) headings = (await ctx.conn.query(plan.valuesSql!, vals)).rows.map(r => sqlLiteral(r[0]));
    return RecordsetObject.open(ctx.conn, plan.build(headings.length ? headings : ['NULL']), { flavor: 'dao', readOnly: true, commandType: 1, params: vals });
  }
  if (p.t.kind !== 'select' && p.t.kind !== 'union') throw new VBRuntimeError(3219, 'Invalid operation.');
  return RecordsetObject.open(ctx.conn, p.t.sql, { flavor: 'dao', readOnly, commandType: 1, params: vals });
}

function sqlLiteral(v: DbValue): string {
  if (v === null) return 'NULL';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'string') return `'${v.replace(/'/g, "''")}'`;
  return 'NULL';
}

/** The SQL of `source` when it names a saved action query, else `source` itself. */
async function sqlOf(ctx: JetContext, source: string): Promise<{ jet: string; self?: string }> {
  if (!ROWS.test(source) && !/^\s*(insert|update|delete)\b/i.test(source)) {
    const q = await savedQuery(ctx, source);
    if (q) return { jet: q.sql, self: q.name };
  }
  return { jet: source };
}

// ---------------------------------------------------------------------------------------------------------------------
// Database

/** A small read-only collection (Count, Item(name or index), For Each). */
export class DaoCollection<T extends VBObject> implements VBObject {
  readonly defaultMember = 'Item';
  constructor(readonly vbTypeName: string, readonly list: T[], private readonly nameOf: (o: T) => string,
    private readonly extra: Record<string, (args: VBValue[]) => VBValue | Promise<VBValue>> = {}) {}
  hasMember(name: string): boolean { return lc(name) === 'count' || lc(name) === 'item'; }
  find(key: VBValue): T {
    const k = plain(key);
    if (typeof k === 'string') {
      const o = this.list.find(x => lc(this.nameOf(x)) === lc(k));
      if (!o) throw new VBRuntimeError(3265, 'Item not found in this collection.');
      return o;
    }
    const i = toNumber(k);
    if (!Number.isInteger(i) || i < 0 || i >= this.list.length) throw new VBRuntimeError(3265, 'Item not found in this collection.');
    return this.list[i];
  }
  getMember(name: string, args: VBValue[]): VBValue {
    switch (lc(name)) {
      case 'count': return this.list.length;
      case 'item': if (!args.length) throw new VBRuntimeError(450); return this.find(args[0]);
    }
    return this.callMethod(name, args) as VBValue;
  }
  setMember(): void { throw new VBRuntimeError(438); }
  callMethod(name: string, args: VBValue[]): VBValue | Promise<VBValue> {
    const l = lc(name);
    if (l === 'refresh') return Empty;
    const f = this.extra[l];
    if (f) return f(args);
    if (this.hasMember(l)) return this.getMember(name, args);
    throw new VBRuntimeError(438);
  }
  items(): VBObject[] { return this.list; }
}

/** A simple object of named read-only properties. */
class PropsObject implements VBObject {
  constructor(readonly vbTypeName: string, private readonly props: Record<string, VBValue>, readonly defaultMember = 'Name') {}
  hasMember(name: string): boolean { return lc(name) in this.props; }
  getMember(name: string, args: VBValue[]): VBValue {
    if (!this.hasMember(name)) throw new VBRuntimeError(438);
    const v = this.props[lc(name)];
    if (args.length) {
      // Relation.Fields(0): a collection property indexed
      if (isObject(v) && v.defaultMember) return v.getMember(v.defaultMember, args);
      throw new VBRuntimeError(450);
    }
    return v;
  }
  setMember(): void { throw new VBRuntimeError(3027, 'Cannot update. Database or object is read-only.'); }
  callMethod(name: string, args: VBValue[]): VBValue { return this.getMember(name, args); }
  peekMember(name: string): VBValue | undefined { return this.props[lc(name)]; }
}

/** DAO type numbers of the table field types. */
export function daoType(f: FieldDef): number {
  switch (f.type) {
    case 'text': return 10;
    case 'memo': case 'hyperlink': return 12;
    case 'datetime': return 8;
    case 'currency': return 5;
    case 'autonumber': return 4;
    case 'yesno': return 1;
    case 'ole': return 11;
    case 'number':
      return ({ byte: 2, integer: 3, long: 4, single: 6, double: 7, decimal: 20 } as const)[f.numberSize ?? 'long'];
  }
}
function daoSize(f: FieldDef): number {
  switch (f.type) {
    case 'text': return f.size ?? 50;
    case 'memo': case 'hyperlink': case 'ole': return 0;
    case 'datetime': case 'currency': return 8;
    case 'autonumber': return 4;
    case 'yesno': return 1;
    case 'number': return ({ byte: 1, integer: 2, long: 4, single: 4, double: 8, decimal: 16 } as const)[f.numberSize ?? 'long'];
  }
}

function fieldObject(f: FieldDef, table: string): VBObject {
  return new PropsObject('Field', {
    name: f.name, type: daoType(f), size: daoSize(f), required: !!f.required || f.type === 'autonumber', defaultvalue: f.defaultValue ?? '',
    sourcetable: table, sourcefield: f.name, allowzerolength: !!f.allowZeroLength, validationrule: f.validationRule ?? '',
    validationtext: f.validationText ?? '', attributes: f.type === 'autonumber' ? 17 : 1, value: Null,
  });
}

class TableDefObject implements VBObject {
  readonly vbTypeName = 'TableDef';
  readonly defaultMember = 'Fields';
  private readonly fields: DaoCollection<VBObject>;
  constructor(private readonly db: DaoDatabase, readonly def: TableDef) {
    this.fields = new DaoCollection('Fields', def.fields.map(f => fieldObject(f, def.name)), o => toStr(o.getMember('Name', [])));
  }
  hasMember(name: string): boolean {
    return ['name', 'fields', 'indexes', 'validationrule', 'validationtext', 'attributes', 'connect', 'sourcetablename', 'updatable'].includes(lc(name));
  }
  getMember(name: string, args: VBValue[]): VBValue {
    switch (lc(name)) {
      case 'name': return this.def.name;
      case 'fields': return args.length ? this.fields.find(args[0]) : this.fields;
      case 'indexes': return new DaoCollection('Indexes', this.def.indexes.map(i => new PropsObject('Index', {
        name: i.name, primary: !!i.primary, unique: !!i.unique || !!i.primary,
        fields: i.fields.map(f => `+${f.name}`).join(';'),
      })), o => toStr(o.getMember('Name', [])));
      case 'validationrule': return this.def.validationRule ?? '';
      case 'validationtext': return this.def.validationText ?? '';
      case 'attributes': return 0;
      case 'connect': case 'sourcetablename': return '';
      case 'updatable': return true;
    }
    return this.callMethod(name, args) as VBValue;
  }
  setMember(): void { throw new VBRuntimeError(3027, 'Cannot update. Database or object is read-only.'); }
  callMethod(name: string, args: VBValue[]): VBValue | Promise<VBValue> {
    switch (lc(name)) {
      case 'recordcount':
        return this.db.ctx.conn.query(`SELECT COUNT(*) FROM ${quote(this.def.name)}`).then(r => Number(r.rows[0]?.[0] ?? 0));
      case 'openrecordset':
        return openJetRecordset(this.db.ctx, this.def.name, given(args[0]) ? toNumber(args[0]) : 1);
      case 'refreshlink': return Empty;
    }
    if (this.hasMember(name)) return this.getMember(name, args);
    throw new VBRuntimeError(438);
  }
}

class ParameterObj implements VBObject {
  readonly vbTypeName = 'Parameter';
  readonly defaultMember = 'Value';
  value: VBValue = Empty;
  constructor(readonly name: string) {}
  hasMember(name: string): boolean { return ['name', 'value', 'type', 'direction'].includes(lc(name)); }
  getMember(name: string): VBValue {
    switch (lc(name)) {
      case 'name': return this.name;
      case 'value': return this.value;
      case 'type': return 10;
      case 'direction': return 1;
    }
    throw new VBRuntimeError(438);
  }
  setMember(name: string, _args: VBValue[], value: VBValue): void {
    if (lc(name) !== 'value') throw new VBRuntimeError(3027);
    this.value = plain(value);
  }
  callMethod(name: string): VBValue { return this.getMember(name); }
  peekMember(name: string): VBValue | undefined { try { return this.getMember(name); } catch { return undefined; } }
}

export class QueryDefObject implements VBObject {
  readonly vbTypeName = 'QueryDef';
  readonly defaultMember = 'Parameters';
  private params: ParameterObj[] = [];
  private affected = 0;
  private constructor(private readonly db: DaoDatabase, private name: string, private sql: string, private saved: boolean) {}

  static async make(db: DaoDatabase, name: string, sql: string, saved: boolean): Promise<QueryDefObject> {
    const q = new QueryDefObject(db, name, sql, saved);
    await q.loadParams();
    return q;
  }

  private async loadParams(): Promise<void> {
    let names: string[] = [];
    try { names = (await prepareJet(this.db.ctx, this.sql, this.saved ? this.name : undefined)).params; } catch { /* reported when it runs */ }
    const old = new Map(this.params.map(p => [lc(p.name), p]));
    this.params = names.map(n => old.get(lc(n)) ?? new ParameterObj(n));
  }

  private get parameters(): DaoCollection<ParameterObj> {
    return new DaoCollection('Parameters', this.params, p => p.name);
  }

  hasMember(name: string): boolean {
    return ['name', 'sql', 'type', 'parameters', 'recordsaffected', 'fields', 'connect', 'returnsrecords', 'updatable'].includes(lc(name));
  }
  getMember(name: string, args: VBValue[]): VBValue {
    switch (lc(name)) {
      case 'name': return this.name;
      case 'sql': return this.sql;
      case 'type': return DB_QTYPE[queryTypeOf(this.sql)];
      case 'parameters': return args.length ? this.parameters.find(args[0]) : this.parameters;
      case 'recordsaffected': return this.affected;
      case 'connect': return '';
      case 'returnsrecords': { const k = queryTypeOf(this.sql); return k === 'select' || k === 'union' || k === 'crosstab'; }
      case 'updatable': return true;
      case 'fields': return this.callMethod('Fields', args) as VBValue;
    }
    return this.callMethod(name, args) as VBValue;
  }
  setMember(name: string, args: VBValue[], value: VBValue): void | Promise<void> {
    switch (lc(name)) {
      case 'sql': {
        this.sql = toStr(value);
        const save = this.saved && this.db.ctx.queries ? this.db.ctx.queries.get(this.name).then(q => this.db.ctx.queries!.save({ ...(q ?? { name: this.name }), name: this.name, sql: this.sql, design: undefined }, this.name)) : Promise.resolve();
        return save.then(() => this.loadParams()).catch(e => { throw dbError(e, 3075); });
      }
      case 'parameters':
        if (!args.length) throw new VBRuntimeError(450);
        this.parameters.find(args[0]).value = plain(value);
        return;
      case 'name':
        if (this.saved && this.db.ctx.queries) {
          const to = toStr(value);
          return this.db.ctx.queries.rename(this.name, to).then(() => { this.name = to; }).catch(e => { throw dbError(e, 3012); });
        }
        this.name = toStr(value);
        return;
    }
    throw new VBRuntimeError(this.hasMember(name) ? 3027 : 438);
  }
  private values(): DbValue[] { return this.params.map(p => dbValueOfVb(p.value)); }

  callMethod(name: string, args: VBValue[]): VBValue | Promise<VBValue> {
    const ctx = this.db.ctx;
    switch (lc(name)) {
      case 'execute': return (async () => {
        const p = await prepareJet(ctx, this.sql, this.saved ? this.name : undefined);
        const opts = given(args[0]) ? toNumber(args[0]) : 0;
        this.affected = await executeJet(ctx, p, this.values(), { failOnError: (opts & dbFailOnError) !== 0 });
        this.db.affected = this.affected;
        return Empty;
      })();
      case 'openrecordset': {
        // a parameter set to Null is a value too; a never-set one is the classic "too few parameters"
        const unset = this.params.filter(p => p.value === Empty).length;
        if (unset) throw tooFew(unset);
        return openJetRecordset(ctx, this.sql,given(args[0]) ? toNumber(args[0]) : 2, this.values(), this.saved ? this.name : undefined);
      }
      case 'fields': return (async () => {
        const rs = await openJetRecordset(ctx, this.sql, 4, this.params.map(() => null), this.saved ? this.name : undefined);
        const f = rs.getMember('Fields', args);
        return f;
      })();
      case 'close': return Empty;
    }
    if (this.hasMember(name)) return this.getMember(name, args);
    throw new VBRuntimeError(438);
  }
  peekMember(name: string): VBValue | undefined {
    return ['name', 'sql'].includes(lc(name)) ? this.getMember(name, []) : undefined;
  }
}

/** CurrentDb. */
export class DaoDatabase implements VBObject {
  readonly vbTypeName = 'Database';
  affected = 0;
  constructor(readonly ctx: JetContext, private readonly name: string) {}

  hasMember(name: string): boolean { return ['name', 'recordsaffected', 'connect', 'updatable', 'version'].includes(lc(name)); }

  getMember(name: string, args: VBValue[]): VBValue {
    switch (lc(name)) {
      case 'name': return this.name;
      case 'recordsaffected': return this.affected;
      case 'connect': return '';
      case 'updatable': return true;
      case 'version': return '4.0';
    }
    return this.callMethod(name, args) as VBValue;
  }

  setMember(name: string): void { throw new VBRuntimeError(this.hasMember(name) ? 3027 : 438); }

  private stores(): { schema: SchemaStore; queries: QueryStore; vdb: VdbFile } {
    const { schema, queries, vdb } = this.ctx;
    if (!schema || !queries || !vdb) throw new VBRuntimeError(3251, 'Operation is not supported for this type of object.');
    return { schema, queries, vdb };
  }

  async tableDefs(): Promise<DaoCollection<TableDefObject>> {
    const { schema } = this.stores();
    const list: TableDefObject[] = [];
    for (const n of await schema.tableNames()) {
      const t = await schema.get(n).catch(() => null);
      if (t) list.push(new TableDefObject(this, t));
    }
    return new DaoCollection('TableDefs', list, t => t.def.name);
  }

  async queryDefs(): Promise<DaoCollection<QueryDefObject>> {
    const { queries } = this.stores();
    const list: QueryDefObject[] = [];
    for (const n of await queries.names()) {
      const q = await queries.get(n);
      if (q) list.push(await QueryDefObject.make(this, q.name, q.sql, true));
    }
    return new DaoCollection('QueryDefs', list, q => toStr(q.getMember('Name', [])), {
      delete: a => this.deleteQueryDef(toStr(a[0])),
      append: () => Empty,
    });
  }

  private async relations(): Promise<DaoCollection<VBObject>> {
    const { schema, vdb } = this.stores();
    const rels = await new RelationshipStore(vdb, schema).list();
    return new DaoCollection<VBObject>('Relations', rels.map(r => {
      const fields = new DaoCollection('Fields', r.fields.map(f => new PropsObject('Field', { name: f.field, foreignname: f.foreignField })), o => toStr(o.getMember('Name', [])));
      const attributes = (r.enforce ? 0 : 2) | (r.cascadeUpdate ? 256 : 0) | (r.cascadeDelete ? 4096 : 0) | (r.joinType === 2 ? 0x1000000 : r.joinType === 3 ? 0x2000000 : 0);
      return new PropsObject('Relation', { name: r.name, table: r.table, foreigntable: r.foreignTable, fields, attributes });
    }), o => toStr(o.getMember('Name', [])));
  }

  private async deleteQueryDef(name: string): Promise<VBValue> {
    const { queries } = this.stores();
    if (!(await queries.get(name))) throw new VBRuntimeError(3265, 'Item not found in this collection.');
    await queries.remove(name);
    return Empty;
  }

  callMethod(name: string, args: VBValue[]): VBValue | Promise<VBValue> {
    const ctx = this.ctx;
    const n = args.length;
    switch (lc(name)) {
      case 'execute': return (async () => {
        if (n < 1 || n > 2) throw new VBRuntimeError(450);
        const src = await sqlOf(ctx, toStr(args[0]));
        const p = await prepareJet(ctx, src.jet, src.self);
        const opts = given(args[1]) ? toNumber(args[1]) : 0;
        this.affected = await executeJet(ctx, p, [], { failOnError: (opts & dbFailOnError) !== 0 });
        return Empty;
      })();
      case 'openrecordset':
        if (n < 1 || n > 4) throw new VBRuntimeError(450);
        return openJetRecordset(ctx, toStr(args[0]), given(args[1]) ? toNumber(args[1]) : 2);
      case 'tabledefs': return this.tableDefs().then(c => (n ? c.find(args[0]) : c));
      case 'querydefs': return this.queryDefs().then(c => (n ? c.find(args[0]) : c));
      case 'relations': return this.relations().then(c => (n ? c.find(args[0]) : c));
      case 'createquerydef': return (async () => {
        const qn = given(args[0]) ? toStr(args[0]) : '';
        const sql = given(args[1]) ? toStr(args[1]) : '';
        if (qn) {
          const { queries } = this.stores();
          try { await queries.save({ name: qn, sql }); } catch (e) { throw dbError(e, 3012); }
        }
        return QueryDefObject.make(this, qn, sql, qn !== '');
      })();
      case 'close': return Empty;
      case 'containers': case 'properties': throw new VBRuntimeError(3251, 'Operation is not supported for this type of object.');
    }
    if (this.hasMember(name)) return this.getMember(name, args);
    throw new VBRuntimeError(438);
  }

  peekMember(name: string): VBValue | undefined { return this.hasMember(name) ? this.getMember(name, []) : undefined; }
}
