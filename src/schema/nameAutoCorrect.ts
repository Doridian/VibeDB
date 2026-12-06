// Name AutoCorrect, loosely as in Access: when a table or a table's field is renamed, saved forms and reports that
// name it (RecordSource, ControlSource, RowSource, Filter, OrderBy, a report's grouping fields, a subform's source)
// are rewritten. Saved queries are the QueryStore's (renameReferences / renameFieldReferences). Event code is not
// touched. Works on the stored JSON as it is, so partial or older definitions survive untouched.

import type { VdbFile } from '../db/vdbFile';
import { renameFieldInExpr, renameFieldInJet, renameInJet } from '../query/jetSql';

const lc = (s: string) => s.toLowerCase();
const same = (a: string, b: string) => lc(a) === lc(b);
const isSelect = (s: string) => /^\s*(select|transform|parameters)\b/i.test(s);
const SENTINEL = '__vdb_probe__';
const readsTable = (sql: string, table: string) => renameInJet(sql, table, SENTINEL) !== sql;

type Json = Record<string, unknown>;
const str = (x: unknown): x is string => typeof x === 'string';

interface Stored { name: string; data: Json }

async function load(vdb: VdbFile, kind: 'form' | 'report'): Promise<Stored[]> {
  const out: Stored[] = [];
  for (const o of await vdb.objects(kind)) {
    try { out.push({ name: o.name, data: JSON.parse(o.data) as Json }); } catch { /* not JSON: leave it */ }
  }
  return out;
}

const controlsOf = (d: Json): Json[] => (Array.isArray(d.controls) ? (d.controls as Json[]).filter(c => c && typeof c === 'object') : []);
const propsOf = (c: Json): Json => ((c.props && typeof c.props === 'object' ? c.props : (c.props = {})) as Json);

/** Renames in a text property; returns whether anything changed. */
function set(obj: Json, key: string, f: (v: string) => string): boolean {
  const v = obj[key];
  if (!str(v) || !v) return false;
  const n = f(v);
  if (n === v) return false;
  obj[key] = n;
  return true;
}

async function save(vdb: VdbFile, kind: 'form' | 'report', list: Stored[], changed: Set<string>): Promise<string[]> {
  for (const s of list) if (changed.has(s.name)) await vdb.saveObject(kind, s.name, JSON.stringify(s.data));
  return [...changed];
}

/** Table (or query) `from` became `to`. Returns the names of the forms and reports that changed. */
export async function renameTableInObjects(vdb: VdbFile, from: string, to: string): Promise<{ forms: string[]; reports: string[] }> {
  const run = async (kind: 'form' | 'report') => {
    const list = await load(vdb, kind);
    const changed = new Set<string>();
    const src = (v: string) => (same(v.trim(), from) ? to : isSelect(v) ? renameInJet(v, from, to) : v);
    for (const s of list) {
      if (set(propsOf(s.data), 'RecordSource', src)) changed.add(s.name);
      for (const c of controlsOf(s.data)) {
        const p = propsOf(c);
        if (set(p, 'RowSource', src)) changed.add(s.name);
        if (set(p, 'SourceObject', v => (same(v, from) ? to : v))) changed.add(s.name);
      }
    }
    return save(vdb, kind, list, changed);
  };
  return { forms: await run('form'), reports: await run('report') };
}

/** Field `from` of table `table` became `to`. Returns the names of the forms and reports that changed. */
export async function renameFieldInObjects(vdb: VdbFile, table: string, from: string, to: string): Promise<{ forms: string[]; reports: string[] }> {
  const queries = new Map<string, string>();
  for (const q of await vdb.objects('query')) {
    try { queries.set(lc(q.name), (JSON.parse(q.data) as { sql: string }).sql); } catch { /* skip */ }
  }
  const reads = (source: string): boolean => {
    const s = source.trim();
    if (!s) return false;
    if (same(s, table)) return true;
    if (isSelect(s)) return readsTable(s, table);
    const q = queries.get(lc(s));
    return q !== undefined && readsTable(q, table);
  };
  const expr = (v: string) => (v.startsWith('=') ? renameFieldInExpr(v, from, to) : same(v.trim(), from) || same(v.trim().replace(/^\[|\]$/g, ''), from) ? to : v);
  const run = async (kind: 'form' | 'report') => {
    const list = await load(vdb, kind);
    const changed = new Set<string>();
    for (const s of list) {
      const props = propsOf(s.data);
      if (str(props.RecordSource) && reads(props.RecordSource)) {
        for (const k of ['Filter', 'OrderBy']) if (set(props, k, v => renameFieldInExpr(v, from, to))) changed.add(s.name);
        for (const c of controlsOf(s.data)) if (set(propsOf(c), 'ControlSource', expr)) changed.add(s.name);
        if (Array.isArray(s.data.groups)) for (const g of s.data.groups as Json[]) if (g && set(g, 'controlSource', expr)) changed.add(s.name);
      }
      for (const c of controlsOf(s.data)) {
        const p = propsOf(c);
        if (str(p.RowSource) && isSelect(p.RowSource) && set(p, 'RowSource', v => renameFieldInJet(v, table, from, to))) changed.add(s.name);
      }
    }
    return save(vdb, kind, list, changed);
  };
  return { forms: await run('form'), reports: await run('report') };
}
