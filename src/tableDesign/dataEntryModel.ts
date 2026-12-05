// "Create table by entering data": the blank datasheet's content and what becomes of it. Types are guessed from what was
// typed (the way the classic tool does), empty columns are dropped, and the rows are inserted after the table is made.
// No DOM here, so tests can drive it.

import type { DbValue } from '../backend/vdbApi';
import { parseInput, parseDateInput } from '../schema/fieldValues';
import { validateTableDef } from '../schema/ddl';
import { newField, TEXT_SIZE_MAX, type FieldDef, type TableDef } from '../schema/types';
import type { SchemaStore } from '../schema/schemaStore';
import type { VdbFile } from '../db/vdbFile';
import { chooseName, type SavePrompts } from './saveFlow';

export const ENTRY_COLUMNS = 10;
export const ENTRY_ROWS = 20;

const lc = (s: string) => s.toLowerCase();
const INT = /^[+-]?\d+$/;
const NUM = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const YESNO = new Set(['yes', 'no', 'true', 'false', 'on', 'off']);

/** A column's field: Number (Long Integer) when all whole numbers, Double for other numbers, Date/Time, Yes/No, else Text. */
export function inferField(name: string, texts: string[]): FieldDef {
  const vals = texts.map(t => t.trim()).filter(v => v !== '');
  if (vals.length && vals.every(v => INT.test(v) && !/^[+-]?0\d/.test(v))) {
    const long = vals.every(v => Math.abs(Number(v)) <= 2147483647);
    return { ...newField(name, 'number'), numberSize: long ? 'long' : 'double' };
  }
  if (vals.length && vals.every(v => NUM.test(v) && !/^[+-]?0\d+$/.test(v))) return { ...newField(name, 'number'), numberSize: 'double' };
  if (vals.length && vals.every(v => !NUM.test(v) && /\d/.test(v) && parseDateInput(v) !== undefined)) return newField(name, 'datetime');
  if (vals.length && vals.every(v => YESNO.has(lc(v)))) return newField(name, 'yesno');
  const longest = Math.max(0, ...texts.map(t => t.length));
  if (longest > TEXT_SIZE_MAX) return newField(name, 'memo');
  const f = newField(name, 'text');
  f.size = longest <= 50 ? 50 : longest <= 100 ? 100 : TEXT_SIZE_MAX;
  return f;
}

export interface EntryColumn { name: string; cells: string[] }

/** The columns that hold something, with only the rows that hold something. */
export function usedColumns(columns: EntryColumn[]): { name: string; texts: string[] }[] {
  const nonEmptyRows = new Set<number>();
  for (const c of columns) c.cells.forEach((t, r) => { if (t.trim() !== '') nonEmptyRows.add(r); });
  const rows = [...nonEmptyRows].sort((a, b) => a - b);
  return columns.filter(c => c.cells.some(t => t.trim() !== '')).map(c => ({ name: c.name.trim(), texts: rows.map(r => c.cells[r] ?? '') }));
}

export type EntryOutcome = 'saved' | 'cancelled' | 'failed' | 'empty';

/**
 * Creates the table from `columns`: name asked first, then the offer of an AutoNumber "ID" key, then the table and its
 * rows are written. Returns the outcome and (when saved) the table name.
 */
export async function saveEnteredData(
  columns: EntryColumn[], store: SchemaStore, vdb: VdbFile, p: SavePrompts,
): Promise<{ result: EntryOutcome; name?: string }> {
  const used = usedColumns(columns);
  if (!used.length) return { result: 'empty' };
  const names = used.map(c => c.name);
  const dup = names.find((n, i) => names.findIndex(m => lc(m) === lc(n)) !== i);
  if (dup) { await p.showProblems([`The field name '${dup}' is used more than once. Rename one of the columns.`]); return { result: 'failed' }; }
  const fields = used.map(c => inferField(c.name, c.texts));
  try {
    const name = await chooseName(store, p);
    if (name === null) return { result: 'cancelled' };
    const key = await p.askCreateKey();
    if (key === null) return { result: 'cancelled' };
    const def: TableDef = { name, fields, indexes: [] };
    if (key) {
      let id = 'ID';
      for (let n = 1; names.some(x => lc(x) === lc(id)); n++) id = `ID${n}`;
      def.fields = [newField(id, 'autonumber'), ...fields];
      def.indexes = [{ name: 'PrimaryKey', primary: true, unique: true, fields: [{ name: id }] }];
    }
    const problems = validateTableDef(def);
    if (problems.length) { await p.showProblems(problems); return { result: 'failed' }; }
    await store.create(def);
    const stored = (await store.get(name))!;
    const rows = used[0].texts.length;
    const cols = fields.map(f => stored.fields.find(s => lc(s.name) === lc(f.name))!);
    await vdb.transaction(async tx => {
      const sql = `INSERT INTO "${name.replace(/"/g, '""')}" (${cols.map(c => `"${c.name.replace(/"/g, '""')}"`).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`;
      for (let r = 0; r < rows; r++) {
        const values: DbValue[] = cols.map((f, c) => {
          const parsed = parseInput(f, used[c].texts[r]);
          return parsed.ok ? parsed.value : null;
        });
        await tx.execute(sql, values);
      }
    });
    return { result: 'saved', name };
  } catch (e) {
    await p.showError(e);
    return { result: 'failed' };
  }
}
