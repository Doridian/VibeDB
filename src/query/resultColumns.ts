// What a query result column is "made of", so its datasheet can show it the way the table does: a column that is a plain
// field (also through saved queries, Sum/Min/Max/Avg/First/Last/Nz) takes that field's Format, Decimal Places and, when
// it is not aliased, Caption; CCur(...) is Currency; anything else stays General. Loose by design: found by reading the
// Jet SELECT list (SQLite's result metadata does not say where a column came from).

import type { SchemaStore } from '../schema/schemaStore';
import type { FieldDef } from '../schema/types';
import { selectInfo, type SelectColumn, type SelectInfo } from './jetSql';
import type { QueryStore } from './queryStore';

/** The properties of a result column that come from its origin. */
export type ColumnLook = Partial<Pick<FieldDef, 'type' | 'numberSize' | 'precision' | 'scale' | 'format' | 'decimalPlaces' | 'caption'>>;

/** Looks by result column name (lower case); `rest` applies to every column not named (a crosstab's value columns). */
export interface ColumnLooks { byName: Record<string, ColumnLook>; rest?: ColumnLook }

const lc = (s: string) => s.toLowerCase();
const MAX_DEPTH = 6;

function lookOf(f: FieldDef, aliased: boolean): ColumnLook {
  const out: ColumnLook = { type: f.type === 'autonumber' ? 'number' : f.type };
  if (f.type === 'autonumber') out.numberSize = 'long';
  if (f.numberSize) out.numberSize = f.numberSize;
  if (f.precision !== undefined) out.precision = f.precision;
  if (f.scale !== undefined) out.scale = f.scale;
  if (f.format) out.format = f.format;
  if (f.decimalPlaces !== undefined) out.decimalPlaces = f.decimalPlaces;
  if (f.caption && !aliased) out.caption = f.caption;
  return out;
}

class Resolver {
  constructor(private readonly schema: SchemaStore, private readonly queries: QueryStore) {}

  /** The look of a plain field `name` read from `source` (a table or a saved query). */
  private async fieldIn(source: string, name: string, depth: number): Promise<ColumnLook | undefined> {
    const t = await this.schema.get(source);
    if (t) {
      const f = t.fields.find(x => lc(x.name) === lc(name));
      return f ? lookOf(f, false) : undefined;
    }
    const q = await this.queries.get(source);
    const info = q && depth < MAX_DEPTH ? selectInfo(q.sql) : null;
    if (!info) return undefined;
    return (await this.looks(info, depth + 1)).byName[lc(name)];
  }

  async column(c: SelectColumn, info: SelectInfo, depth: number): Promise<ColumnLook | undefined> {
    let look: ColumnLook | undefined;
    if (c.field) {
      const tables = c.table ? info.tables.filter(t => lc(t.alias) === lc(c.table!) || lc(t.table) === lc(c.table!)) : info.tables;
      for (const t of tables) {
        look = await this.fieldIn(t.table, c.field, depth);
        if (look) break;
      }
    }
    if (look && c.alias) { look = { ...look }; delete look.caption; }   // an aliased column is named by its alias
    if (c.currency) {
      look = { type: 'currency', format: look?.type === 'currency' && look.format ? look.format : 'Currency',
        ...(look?.type === 'currency' && look.decimalPlaces !== undefined ? { decimalPlaces: look.decimalPlaces } : {}) };
    }
    return look;
  }

  async looks(info: SelectInfo, depth = 0): Promise<ColumnLooks> {
    const out: ColumnLooks = { byName: {} };
    for (const c of info.columns) {
      if (c.star) {
        // every column of the table(s): their own looks, by name
        const tables = c.table ? info.tables.filter(t => lc(t.alias) === lc(c.table!) || lc(t.table) === lc(c.table!)) : info.tables;
        for (const t of tables) {
          const def = await this.schema.get(t.table);
          if (def) {
            for (const f of def.fields) if (!(lc(f.name) in out.byName)) out.byName[lc(f.name)] = lookOf(f, false);
          } else {
            const q = await this.queries.get(t.table);
            const sub = q && depth < MAX_DEPTH ? selectInfo(q.sql) : null;
            if (sub) for (const [k, v] of Object.entries((await this.looks(sub, depth + 1)).byName)) if (!(k in out.byName)) out.byName[k] = v;
          }
        }
        continue;
      }
      const name = c.alias ?? c.field;
      if (!name || lc(name) in out.byName) continue;
      out.byName[lc(name)] = (await this.column(c, info, depth)) ?? {};
    }
    if (info.value) out.rest = (await this.column(info.value, info, depth)) ?? undefined;
    return out;
  }
}

/** The looks of the result columns of Jet query `jet`; undefined when there is nothing to say. */
export async function resultColumns(jet: string, schema: SchemaStore, queries: QueryStore): Promise<ColumnLooks | undefined> {
  const info = selectInfo(jet);
  if (!info) return undefined;
  try {
    const looks = await new Resolver(schema, queries).looks(info);
    return Object.keys(looks.byName).length || looks.rest ? looks : undefined;
  } catch {
    return undefined;
  }
}
