// Saved queries (vdb_objects, kind 'query') and getting them ready to run: translation, parameters, and a SQLite VIEW
// for every select query without parameters (so programs, lookups and other tools can read it like a table).
//
// Parameters are found the classic way: a name that is neither a field nor a table becomes a parameter. SQLite tells us
// which ("no such column: Enter City"), so the query is compiled (EXPLAIN, nothing runs) until it stops complaining.

import { parseDbError } from '../backend/vdbApi';
import type { DbValue } from '../backend/vdbApi';
import type { SqlRunner, VdbFile } from '../db/vdbFile';
import type { SchemaStore } from '../schema/schemaStore';
import { queryTypeOf, renameFieldInJet, renameInJet, translate, type Translation } from './jetSql';
import { renameFieldInDesign, renameTableInDesign } from './design/renameInDesign';
import type { QueryApi, QuerySource, QueryType, SavedQuery, SourceField } from './queryTypes';

const lc = (s: string) => s.toLowerCase();
const quote = (s: string) => `"${s.replace(/"/g, '""')}"`;
const fail = (n: number, msg: string): Error => new Error(`${n}|${msg}`);
const MAX_PARAMS = 50;

/** A query ready to run: the translation (with ?N parameters) and the parameter names in ?N order. */
export interface PreparedQuery {
  translation: Translation;
  params: string[];
}

interface StoredData { sql: string; design?: unknown }

function parseData(data: string): StoredData {
  try {
    const d = JSON.parse(data) as StoredData;
    if (typeof d?.sql === 'string') return d;
  } catch { /* plain SQL */ }
  return { sql: data };
}

/** SQLite's complaint as the user should read it; the missing column (a parameter) when that is what it is. */
function compileProblem(e: unknown): { param?: string; message: string } {
  const { message } = parseDbError(e);
  const col = /no such column: (.+?)(?: - should this be a string literal.*)?$/i.exec(message);
  if (col) return { param: col[1].trim().replace(/^"(.*)"$/, '$1'), message };
  const table = /no such table: (?:main\.)?(.+)$/i.exec(message);
  if (table) return { message: `VibeDB cannot find the input table or query '${table[1].trim()}'. Make sure it exists and that its name is spelled correctly.` };
  return { message: `Syntax error in query: ${message}` };
}

export class QueryStore implements QueryApi {
  constructor(private readonly db: VdbFile, private readonly schema: SchemaStore) {}

  async names(): Promise<string[]> {
    return (await this.db.objects('query')).map(o => o.name);
  }

  async get(name: string): Promise<SavedQuery | null> {
    const o = await this.db.getObject('query', name);
    if (!o) return null;
    const d = parseData(o.data);
    return { name: o.name, sql: d.sql, ...(d.design !== undefined ? { design: d.design } : {}) };
  }

  async sources(): Promise<QuerySource[]> {
    const tables = (await this.schema.tableNames()).map(name => ({ name, kind: 'table' as const }));
    const queries = (await this.names()).map(name => ({ name, kind: 'query' as const }));
    return [...tables, ...queries].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }

  async fields(source: string): Promise<SourceField[]> {
    const t = await this.schema.get(source);
    if (t) {
      const pk = new Set(t.indexes.find(i => i.primary)?.fields.map(f => lc(f.name)) ?? []);
      return t.fields.map(f => ({ name: f.name, type: f.type, ...(pk.has(lc(f.name)) ? { primaryKey: true } : {}) }));
    }
    const q = await this.get(source);
    if (!q) return [];
    const p = await this.prepare(q.sql);
    if (p.translation.kind !== 'select' && p.translation.kind !== 'union') return [];
    const r = await this.db.query(`SELECT * FROM (${p.translation.sql}) LIMIT 0`, p.params.map(() => null));
    return r.columns.map(name => ({ name }));
  }

  typeOf(sql: string): QueryType { return queryTypeOf(sql); }

  /** The saved queries' SQL by lower-case name (for inlining one query into another). */
  private async savedSql(except?: string): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const o of await this.db.objects('query')) if (!except || lc(o.name) !== lc(except)) out.set(lc(o.name), parseData(o.data).sql);
    return out;
  }

  /** Translates `jet` and finds its parameters. Throws "n|message" when it cannot be compiled. */
  async prepare(jet: string, o: { run?: SqlRunner; self?: string } = {}): Promise<PreparedQuery> {
    const run = o.run ?? this.db;
    const saved = await this.savedSql(o.self);
    const params: string[] = [];
    for (;;) {
      const translation = translate(jet, { params, query: n => saved.get(lc(n)) });
      if (!params.length && translation.declared) {
        params.push(...translation.declared);
        continue;
      }
      try {
        for (const sql of compileTargets(translation)) await run.query(`EXPLAIN ${sql}`, params.map(() => null));
        return { translation, params };
      } catch (e) {
        const p = compileProblem(e);
        if (!p.param || params.length >= MAX_PARAMS || params.some(x => lc(x) === lc(p.param!))) throw fail(3075, p.message);
        params.push(p.param);
      }
    }
  }

  async check(sql: string): Promise<string | null> {
    try {
      await this.prepare(sql);
      return null;
    } catch (e) {
      return parseDbError(e).message;
    }
  }

  async save(q: SavedQuery, originalName?: string): Promise<void> {
    if (originalName && lc(originalName) !== lc(q.name)) {
      if (await this.schema.nameTaken(q.name, originalName)) throw fail(3012, `An object named '${q.name}' already exists.`);
    } else if (!originalName && await this.schema.nameTaken(q.name)) {
      throw fail(3012, `An object named '${q.name}' already exists.`);
    }
    translate(q.sql, { query: () => undefined });   // a syntax error refuses the save; unknown names are fine (parameters)
    const data = JSON.stringify(q.design === undefined ? { sql: q.sql } : { sql: q.sql, design: q.design });
    const renamed = !!originalName && originalName !== q.name;
    if (renamed) {
      await this.db.execute(`DROP VIEW IF EXISTS ${quote(originalName!)}`);
      await this.db.renameObject('query', originalName!, q.name);
    }
    await this.db.saveObject('query', q.name, data);
    if (renamed && lc(originalName!) !== lc(q.name)) await this.renameReferences(originalName!, q.name);
    else await this.refreshViews();
  }

  async remove(name: string): Promise<void> {
    await this.db.deleteObject('query', name);
    await this.db.execute(`DROP VIEW IF EXISTS ${quote(name)}`);
    await this.refreshViews();
  }

  async rename(from: string, to: string): Promise<void> {
    const q = await this.get(from);
    if (!q) throw fail(3011, `The query '${from}' does not exist.`);
    await this.save({ ...q, name: to }, from);
  }

  /** After table (or query) `from` was renamed to `to`: stored queries name it anew. */
  async renameReferences(from: string, to: string): Promise<void> {
    for (const o of await this.db.objects('query')) {
      const d = parseData(o.data);
      const sql = renameInJet(d.sql, from, to);
      if (sql !== d.sql) await this.db.saveObject('query', o.name, JSON.stringify({ ...d, sql, ...(d.design !== undefined ? { design: renameTableInDesign(d.design, from, to) } : {}) }));
    }
    await this.refreshViews();
  }

  /** After field `from` of table `table` was renamed to `to`: stored queries that read the table name it anew. */
  async renameFieldReferences(table: string, from: string, to: string): Promise<void> {
    for (const o of await this.db.objects('query')) {
      const d = parseData(o.data);
      const sql = renameFieldInJet(d.sql, table, from, to);
      if (sql !== d.sql) await this.db.saveObject('query', o.name, JSON.stringify({ ...d, sql, ...(d.design !== undefined ? { design: renameFieldInDesign(d.design, table, from, to) } : {}) }));
    }
    await this.refreshViews();
  }

  /**
   * Makes the VIEWs match the saved queries: one per select query without parameters that compiles. Views of changed
   * or broken queries are dropped first (a broken view would make SQLite refuse later table renames).
   */
  async refreshViews(): Promise<void> {
    const queries = await this.db.objects('query');
    for (const q of queries) await this.db.execute(`DROP VIEW IF EXISTS ${quote(q.name)}`);
    for (const q of queries) {
      try {
        const p = await this.prepare(parseData(q.data).sql);
        const k = p.translation.kind;
        if (p.params.length || (k !== 'select' && k !== 'union')) continue;
        await this.db.execute(`CREATE VIEW ${quote(q.name)} AS ${p.translation.sql}`);
      } catch {
        // a query that does not compile now (a table it reads was deleted): no view until it does
      }
    }
  }
}

/** The statements that must compile for a translation to run (a crosstab: its heading query and its final form). */
export function compileTargets(t: Translation): string[] {
  if (t.crosstab) return [...(t.crosstab.valuesSql ? [t.crosstab.valuesSql] : []), t.crosstab.build(t.crosstab.fixed ?? ['NULL'])];
  return [t.sql];
}

/** A parameter value typed by the user, as the database should get it (numbers as numbers, dates as stored). */
export function paramValue(text: string): DbValue {
  const s = text.trim();
  if (s === '') return null;
  if (/^[-+]?(\d+\.?\d*|\.\d+)$/.test(s)) return Number(s);
  return text;
}
