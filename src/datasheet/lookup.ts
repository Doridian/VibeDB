// A field's Lookup tab as a list: the rows its Row Source gives, which column is stored (Bound Column) and which one the
// cell shows (the first column whose Column Width is not 0, so a hidden key column shows the name next to it).

import type { DbValue } from '../backend/vdbApi';
import type { SqlRunner } from '../db/vdbFile';
import { q } from '../schema/ddl';
import type { FieldDef } from '../schema/types';

/** Twips per pixel at 96 dpi. */
const TWIPS_PER_PX = 15;

export interface LookupList {
  rows: DbValue[][];
  /** 0-based: the column the field stores. */
  bound: number;
  /** 0-based: the column the cell shows. */
  shown: number;
  /** Per column: its width in pixels, 0 when hidden, null when not set. */
  widths: (number | null)[];
  limitToList: boolean;
}

/** "0;1440" -> [0, 96] (pixels); missing entries are null. */
export function parseColumnWidths(spec: string | undefined, count: number): (number | null)[] {
  const parts = (spec ?? '').split(';');
  return Array.from({ length: count }, (_, i) => {
    const s = parts[i]?.trim().replace(/twips?$/i, '').trim();
    if (!s) return null;
    const n = Number(s);
    return Number.isFinite(n) && n >= 0 ? Math.round(n / TWIPS_PER_PX) : null;
  });
}

/** A Value List ("a;b;c", items may be quoted) as rows of `columns` items each. */
export function parseValueList(source: string, columns: number): string[][] {
  const values: string[] = [];
  // an item is a quoted string (which may hold ';') or anything up to the next ';'
  for (const m of source.matchAll(/\s*(?:"((?:[^"]|"")*)"|'((?:[^']|'')*)'|([^;]*?))\s*(?:;|$)/gy)) {
    if (m[0] === '' && m.index === source.length) break;
    values.push(m[1] !== undefined ? m[1].replace(/""/g, '"') : m[2] !== undefined ? m[2].replace(/''/g, "'") : m[3]);
  }
  const rows: string[][] = [];
  for (let i = 0; i < values.length; i += columns) rows.push(values.slice(i, i + columns));
  return rows;
}

/** True when the field edits through a list (combo box or list box with a row source). */
export const hasLookup = (f: FieldDef): boolean =>
  (f.lookup?.displayControl === 'combobox' || f.lookup?.displayControl === 'listbox') && !!f.lookup.rowSource?.trim();

/** The SQL that gives a table-type Row Source's rows: a SELECT as written, otherwise a table or view name. */
function rowSourceSql(source: string): string {
  const s = source.trim().replace(/;\s*$/, '');
  return /^(select|with)\b/i.test(s) ? s : `SELECT * FROM ${q(s.replace(/^\[(.*)\]$/, '$1'))}`;
}

/** The lookup list of `f`, or null when it has none. A Row Source that cannot be read gives an empty list. */
export async function loadLookup(run: SqlRunner, f: FieldDef): Promise<LookupList | null> {
  if (!hasLookup(f)) return null;
  const lk = f.lookup!;
  const columns = Math.max(1, lk.columnCount ?? 1);
  let rows: DbValue[][];
  if (lk.rowSourceType === 'values') rows = parseValueList(lk.rowSource!, columns);
  else {
    try {
      rows = (await run.query(rowSourceSql(lk.rowSource!))).rows.map(r => r.slice(0, columns));
    } catch {
      rows = [];
    }
  }
  const widths = parseColumnWidths(lk.columnWidths, columns);
  const bound = Math.min(columns, Math.max(1, lk.boundColumn ?? 1)) - 1;
  const firstShown = widths.findIndex(w => w !== 0);
  const shown = firstShown < 0 ? bound : firstShown;
  // a list that shows another column than it stores can only take its own items (as in the classic tool)
  return { rows, bound, shown, widths, limitToList: !!lk.limitToList || shown !== bound };
}

/** Values compared the loose way a lookup does: the stored 3 matches a list item "3". */
const sameKey = (a: DbValue, b: DbValue): boolean => a !== null && b !== null && typeof a !== 'object' && typeof b !== 'object' && String(a) === String(b);

/** The text the list shows for stored value `v`, or undefined when it is not in the list. */
export function lookupText(l: LookupList, v: DbValue): string | undefined {
  const row = l.rows.find(r => sameKey(r[l.bound], v));
  if (!row) return undefined;
  const t = row[l.shown];
  return t === null || typeof t === 'object' ? '' : String(t);
}

/** The row whose shown text is `text` (any case), or undefined. */
export function lookupRow(l: LookupList, text: string): DbValue[] | undefined {
  const t = text.trim().toLowerCase();
  return l.rows.find(r => r[l.shown] !== null && typeof r[l.shown] !== 'object' && String(r[l.shown]).toLowerCase() === t);
}
