// The records behind a running form: its RecordSource (a table, a saved query or a SELECT statement) opened as a
// DatasheetData, with the form's Filter / OrderBy and a subform's link to its main form as the data's `scope`.
//
// Filter and OrderBy are Jet SQL; they are translated by wrapping them in a SELECT over the table and taking the
// translated clause back out.

import type { DbValue } from '../../backend/vdbApi';
import { DatasheetData } from '../../datasheet/datasheetData';
import type { VdbFile } from '../../db/vdbFile';
import { translate } from '../../query/jetSql';
import type { QueryStore } from '../../query/queryStore';
import type { SchemaStore } from '../../schema/schemaStore';

const lc = (s: string) => s.toLowerCase();
const bracket = (name: string) => `[${name.replace(/]/g, ']]')}]`;

/** Opens `recordSource` (table, saved query, or SELECT). Saved select queries without parameters are SQLite views. */
export async function openRecordSource(vdb: VdbFile, schema: SchemaStore, queries: QueryStore, recordSource: string): Promise<DatasheetData> {
  const src = recordSource.trim();
  if (/^\s*(select|transform|parameters)\b/i.test(src) || /^\(/.test(src)) {
    const p = await queries.prepare(src);
    return DatasheetData.open(vdb, schema, '', { title: 'Query', sql: p.translation.sql, params: p.params.map(() => null) });
  }
  const name = src.replace(/^\[(.*)\]$/, '$1');
  if (await schema.get(name)) return DatasheetData.open(vdb, schema, name);
  const q = await queries.get(name);
  if (!q) throw new Error(`3078|The record source '${name}' specified on this form does not exist.`);
  const views = await vdb.query("SELECT name FROM sqlite_master WHERE type = 'view' AND name = ? COLLATE NOCASE", [name]);
  if (views.rows.length) return DatasheetData.open(vdb, schema, String(views.rows[0][0]));
  const p = await queries.prepare(q.sql, { self: q.name });
  return DatasheetData.open(vdb, schema, '', { title: q.name, sql: p.translation.sql, params: p.params.map(() => null) });
}

/** The table name the scope's SQL is written against (a subquery source has none: its columns are used bare). */
function anchor(data: DatasheetData): string { return data.source ? '__src' : data.def.name; }

/** A Jet WHERE condition as SQLite SQL over the record source's columns. Throws 3075 when it cannot be read. */
export function jetCondition(data: DatasheetData, jet: string): string {
  const t = bracket(anchor(data));
  const prefix = `SELECT * FROM ${t} WHERE `;
  const out = translate(`SELECT * FROM ${t} WHERE (${jet})`).sql;
  if (!out.startsWith(prefix)) throw new Error(`3075|Syntax error in the filter '${jet}'.`);
  return out.slice(prefix.length);
}

/** A Jet ORDER BY list as SQLite SQL. */
export function jetOrder(data: DatasheetData, jet: string): string {
  const t = bracket(anchor(data));
  const prefix = `SELECT * FROM ${t} ORDER BY `;
  const out = translate(`SELECT * FROM ${t} ORDER BY ${jet}`).sql;
  if (!out.startsWith(prefix)) throw new Error(`3075|Syntax error in the sort order '${jet}'.`);
  return out.slice(prefix.length);
}

export interface Scope {
  filter?: string;
  orderBy?: string;
  /** A subform's link: child field = value (all must match). */
  link?: { field: string; value: DbValue }[];
}

/** Sets the data's scope from the form's Filter / OrderBy and link fields (the caller requeries). */
export function applyScope(data: DatasheetData, s: Scope): void {
  const parts: string[] = [];
  const params: DbValue[] = [];
  if (s.filter?.trim()) parts.push(jetCondition(data, s.filter));
  for (const l of s.link ?? []) {
    const f = data.fields.find(x => lc(x.name) === lc(l.field));
    const col = `"${(f?.name ?? l.field).replace(/"/g, '""')}"`;
    if (l.value === null) parts.push('0');   // the main form is on a new record: no child records
    else { parts.push(`${col} = ?`); params.push(l.value); }
  }
  data.scope = {
    ...(parts.length ? { where: { sql: parts.join(' AND '), params } } : {}),
    ...(s.orderBy?.trim() ? { orderBy: jetOrder(data, s.orderBy) } : {}),
  };
}

/** Splits 'A;B' link field lists. */
export const splitFields = (s: unknown): string[] =>
  typeof s === 'string' ? s.split(';').map(x => x.trim().replace(/^\[(.*)\]$/, '$1')).filter(Boolean) : [];
