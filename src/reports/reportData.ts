// The records behind a report: its RecordSource (a table, a saved query or a SELECT statement) read in full, with the
// report's Filter (when FilterOn) and an OpenReport WHERE condition applied in SQL, and each column's field (Format,
// Decimal Places, type) so values become VB values and text boxes show them like the table does.

import type { DbValue } from '../backend/vdbApi';
import type { VdbFile } from '../db/vdbFile';
import { translate } from '../query/jetSql';
import type { QueryStore } from '../query/queryStore';
import { resultColumns } from '../query/resultColumns';
import type { SchemaStore } from '../schema/schemaStore';
import { kindOf } from '../schema/fieldValues';
import { newField, type FieldDef } from '../schema/types';
import { parseDateText, toVB } from '@vb/run/data/dbValues';
import { Null, type VBValue } from '@vb/lang/values';
import type { ReportColumn, ReportData } from './engine';
import type { ReportDef } from './reportModel';

const lc = (s: string) => s.toLowerCase();
const quote = (n: string) => `"${n.replace(/"/g, '""')}"`;

export interface DataContext {
  vdb: VdbFile;
  schema: SchemaStore;
  queries: QueryStore;
  /** Enter Parameter Value; null = Cancel. */
  askParameter?(name: string): Promise<string | null>;
}

/** A Jet condition over the source's columns as SQLite SQL (its columns are used bare). */
export function sqlCondition(jet: string): string {
  const prefix = 'SELECT * FROM [__src] WHERE ';
  const out = translate(`SELECT * FROM [__src] WHERE (${jet})`).sql;
  if (!out.startsWith(prefix)) throw new Error(`3075|Syntax error in the filter '${jet}'.`);
  return out.slice(prefix.length);
}

export class CancelledError extends Error {
  constructor() { super('cancelled'); }
}

function vbOf(v: DbValue, field: FieldDef | undefined): VBValue {
  if (v === null) return Null;
  if (field) return toVB(v, kindOf(field));
  if (typeof v === 'string') return parseDateText(v) ?? v;
  if (typeof v === 'object') return Null;
  return v;
}

/** Reads the report's records. `where`: an extra Jet condition (DoCmd.OpenReport's WhereCondition). */
export async function fetchReportData(ctx: DataContext, def: ReportDef, where?: string): Promise<ReportData> {
  const src = def.props.RecordSource.trim();
  if (!src) return { columns: [], rows: [[]] };
  let sql: string;
  let paramNames: string[] = [];
  let fields = new Map<string, FieldDef>();
  let jet: string | null = null;
  const name = src.replace(/^\[(.*)\]$/, '$1');
  const table = /^\s*(select|transform|parameters)\b/i.test(src) ? null : await ctx.schema.get(name);
  if (table) {
    sql = `SELECT * FROM ${quote(table.name)}`;
    fields = new Map(table.fields.map(f => [lc(f.name), f]));
  } else {
    if (/^\s*(select|transform|parameters)\b/i.test(src)) jet = src;
    else {
      const q = await ctx.queries.get(name);
      if (!q) throw new Error(`3078|The record source '${name}' specified on this report does not exist.`);
      jet = q.sql;
    }
    const p = await ctx.queries.prepare(jet, /^\s*select/i.test(src) ? {} : { self: name });
    sql = p.translation.sql;
    paramNames = p.params;
    const looks = await resultColumns(jet, ctx.schema, ctx.queries).catch(() => undefined);
    if (looks) {
      for (const [k, look] of Object.entries(looks.byName)) {
        if (look.type) fields.set(k, { ...newField(k, look.type), ...look, name: k } as FieldDef);
      }
    }
  }
  const conds: string[] = [];
  if (def.props.FilterOn && def.props.Filter.trim()) conds.push(sqlCondition(def.props.Filter));
  if (where?.trim()) conds.push(sqlCondition(where));
  const params: DbValue[] = [];
  for (const n of paramNames) {
    const v = ctx.askParameter ? await ctx.askParameter(n) : null;
    if (v === null && ctx.askParameter) throw new CancelledError();
    params.push(v === null ? null : /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v);
  }
  const full = conds.length ? `SELECT * FROM (${sql}) AS "__src" WHERE ${conds.map(c => `(${c})`).join(' AND ')}` : sql;
  const r = await ctx.vdb.query(full, params);
  // SQLite names a column 'ProductID:1' when a joined table has one of the same name; the report reads it as ProductID
  const names = r.columns.map(c => {
    const m = /^(.*):\d+$/.exec(c);
    return m && !r.columns.some(o => lc(o) === lc(m[1])) ? m[1] : c;
  });
  const columns: ReportColumn[] = names.map(c => ({ name: c, ...(fields.get(lc(c)) ? { field: fields.get(lc(c)) } : {}) }));
  const rows = r.rows.map(row => row.map((v, i) => vbOf(v, columns[i].field)));
  return { columns, rows };
}
