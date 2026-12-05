// Importing delimited text: the data of the Text Import Wizard without its dialogs. Field names come from the first row
// (or Field1, Field2 ...), types are inferred with the same guesser "Create table by entering data" uses, rows that do not
// convert go to a `<Table>_ImportErrors` table, and the primary key is an AutoNumber ID, one of the fields or none.

import { parseDbError, type DbValue } from '../backend/vdbApi';
import type { VdbFile } from '../db/vdbFile';
import { nextName, validObjectName } from '../db/vdbFile';
import { validateField, parseInput } from '../schema/fieldValues';
import type { SchemaStore } from '../schema/schemaStore';
import { newField, type FieldDef, type IndexDef, type TableDef } from '../schema/types';
import { inferField } from '../tableDesign/dataEntryModel';

const lc = (s: string) => s.toLowerCase();
const quote = (s: string) => `"${s.replace(/"/g, '""')}"`;

export interface ImportColumn {
  /** The column of the text (0-based) the values come from. */
  index: number;
  field: FieldDef;
  skip: boolean;
  /** Indexed property for a new table's field. */
  indexed: 'no' | 'duplicates' | 'unique';
}

export type KeyChoice = { kind: 'auto' } | { kind: 'field'; name: string } | { kind: 'none' };

export interface TextTable {
  /** One name per column (from the first row, or Field1 ...), made valid and unique. */
  names: string[];
  /** The data rows, padded to the width of the table. */
  data: string[][];
  /** Row number (1-based, in the file) of data[0]. */
  firstRow: number;
}

/** A name fit for a field: no . ! ` [ ] or control characters, at most 64 characters, not blank. */
export function fieldNameFrom(text: string, index: number): string {
  // eslint-disable-next-line no-control-regex
  let n = text.replace(/[.!`[\]\x00-\x1f]/g, '_').trim();
  if (n.length > 64) n = n.slice(0, 64).trimEnd();
  return n || `Field${index + 1}`;
}

/** Splits parsed rows into names and data. Short rows are padded with empty cells; the width is that of the widest row. */
export function toTextTable(rows: string[][], firstRowNames: boolean): TextTable {
  const width = rows.reduce((w, r) => Math.max(w, r.length), 0);
  const head = firstRowNames && rows.length ? rows[0] : [];
  const names: string[] = [];
  for (let i = 0; i < width; i++) {
    let name = fieldNameFrom(head[i] ?? '', i);
    if (names.some(n => lc(n) === lc(name))) name = nextName(name, names);
    names.push(name);
  }
  const body = firstRowNames ? rows.slice(1) : rows;
  const data = body.map(r => Array.from({ length: width }, (_, i) => r[i] ?? ''));
  return { names, data, firstRow: firstRowNames ? 2 : 1 };
}

/** A column per name with the guessed type of its values. */
export function inferColumns(t: TextTable): ImportColumn[] {
  return t.names.map((name, index) => ({
    index, skip: false, indexed: 'no', field: inferField(name, t.data.map(r => r[index])),
  }));
}

/** The data types the wizard offers for a column. */
export const TYPE_CHOICES: { label: string; make(name: string, longest: number): FieldDef }[] = [
  { label: 'Text', make: (name, longest) => ({ ...newField(name, 'text'), size: longest <= 50 ? 50 : longest <= 100 ? 100 : 255 }) },
  { label: 'Memo', make: name => newField(name, 'memo') },
  { label: 'Byte', make: name => ({ ...newField(name, 'number'), numberSize: 'byte' }) },
  { label: 'Integer', make: name => ({ ...newField(name, 'number'), numberSize: 'integer' }) },
  { label: 'Long Integer', make: name => ({ ...newField(name, 'number'), numberSize: 'long' }) },
  { label: 'Single', make: name => ({ ...newField(name, 'number'), numberSize: 'single' }) },
  { label: 'Double', make: name => ({ ...newField(name, 'number'), numberSize: 'double' }) },
  { label: 'Currency', make: name => newField(name, 'currency') },
  { label: 'Date/Time', make: name => newField(name, 'datetime') },
  { label: 'Yes/No', make: name => newField(name, 'yesno') },
];

/** The label of `f` in TYPE_CHOICES. */
export function typeLabel(f: FieldDef): string {
  switch (f.type) {
    case 'memo': return 'Memo';
    case 'currency': return 'Currency';
    case 'datetime': return 'Date/Time';
    case 'yesno': return 'Yes/No';
    case 'number': return ({ byte: 'Byte', integer: 'Integer', long: 'Long Integer', single: 'Single', double: 'Double', decimal: 'Double' } as const)[f.numberSize ?? 'long'];
    default: return 'Text';
  }
}

/** `col` with the data type of the TYPE_CHOICES entry `label`, under its (possibly changed) name. */
export function withType(col: ImportColumn, label: string, t: TextTable): ImportColumn {
  const choice = TYPE_CHOICES.find(c => c.label === label) ?? TYPE_CHOICES[0];
  const longest = Math.max(0, ...t.data.map(r => (r[col.index] ?? '').length));
  return { ...col, field: choice.make(col.field.name, longest) };
}

export interface ImportPlan {
  table: string;
  append: boolean;
  columns: ImportColumn[];
  key: KeyChoice;
  data: string[][];
  firstRow: number;
}

export interface ImportResult {
  table: string;
  imported: number;
  failed: number;
  errorsTable?: string;
}

/** Maps the columns of the text onto an existing table: by field name when the first row holds names, else by position. */
export function planAppend(def: TableDef, t: TextTable, firstRowNames: boolean): { columns: ImportColumn[]; unmatched: string[] } {
  const targets = def.fields.filter(f => f.type !== 'autonumber');
  const columns: ImportColumn[] = [];
  const unmatched: string[] = [];
  t.names.forEach((name, index) => {
    const field = firstRowNames ? targets.find(f => lc(f.name) === lc(name)) : targets[index];
    if (field && !columns.some(c => c.field === field)) columns.push({ index, field, skip: false, indexed: 'no' });
    else unmatched.push(name);
  });
  return { columns, unmatched };
}

/** The TableDef of the new table (key, indexes) or the problem that keeps it from being made. */
export function newTableDef(plan: ImportPlan): TableDef {
  const used = plan.columns.filter(c => !c.skip);
  const fields = used.map(c => ({ ...c.field }));
  const indexes: IndexDef[] = [];
  for (const c of used) {
    if (c.indexed === 'no') continue;
    indexes.push({ name: c.field.name, unique: c.indexed === 'unique', fields: [{ name: c.field.name }] });
  }
  const def: TableDef = { name: plan.table, fields, indexes };
  if (plan.key.kind === 'auto') {
    let id = 'ID';
    for (let n = 1; fields.some(f => lc(f.name) === lc(id)); n++) id = `ID${n}`;
    def.fields = [newField(id, 'autonumber'), ...fields];
    def.indexes = [{ name: 'PrimaryKey', primary: true, unique: true, fields: [{ name: id }] }, ...indexes];
  } else if (plan.key.kind === 'field') {
    const k = plan.key.name;
    def.indexes = [{ name: 'PrimaryKey', primary: true, unique: true, fields: [{ name: k }] }, ...indexes.filter(i => lc(i.fields[0].name) !== lc(k))];
    const f = def.fields.find(x => lc(x.name) === lc(k));
    if (f) f.required = true;
  }
  return def;
}

/** Problems with a plan before anything is written (empty when it can run). */
export function planProblems(plan: ImportPlan, existing?: TableDef): string[] {
  const out: string[] = [];
  if (!validObjectName(plan.table.trim())) out.push(`'${plan.table}' is not a valid table name.`);
  const used = plan.columns.filter(c => !c.skip);
  if (!used.length) out.push('Choose at least one field to import.');
  if (!plan.append) {
    const names = used.map(c => lc(c.field.name));
    const dup = names.find((n, i) => names.indexOf(n) !== i);
    if (dup) out.push(`The field name '${used.find(c => lc(c.field.name) === dup)!.field.name}' is used more than once.`);
    if (plan.key.kind === 'field' && !used.some(c => lc(c.field.name) === lc(plan.key.kind === 'field' ? plan.key.name : ''))) out.push('Choose a primary key field that you are importing.');
  } else if (!existing) out.push(`The table '${plan.table}' does not exist.`);
  return out;
}

/** The text of `v` for the error table: what a cell holds, shortened. */
const shorten = (s: string): string => (s.length > 60 ? `${s.slice(0, 57)}...` : s);

/**
 * Creates (or appends to) the table and inserts the rows. A row whose cell does not convert, breaks a rule or is refused
 * by the database is not imported; it is written to `<Table>_ImportErrors` (Error, Field, Row) instead.
 */
export async function importText(vdb: VdbFile, schema: SchemaStore, plan: ImportPlan): Promise<ImportResult> {
  let def: TableDef | null;
  if (plan.append) {
    def = await schema.get(plan.table);
    if (!def) throw new Error(`3011|The table '${plan.table}' does not exist.`);
  } else {
    def = newTableDef(plan);
    await schema.create(def);
    def = (await schema.get(plan.table))!;
  }
  const table = def.name;
  const cols = plan.columns.filter(c => !c.skip).map(c => ({ ...c, field: def!.fields.find(f => lc(f.name) === lc(c.field.name))! })).filter(c => c.field);
  const sql = `INSERT INTO ${quote(table)} (${cols.map(c => quote(c.field.name)).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`;
  const errors: { error: string; field: string; row: number }[] = [];
  let imported = 0;
  await vdb.transaction(async tx => {
    for (let r = 0; r < plan.data.length; r++) {
      const row = plan.data[r];
      if (row.every(c => c.trim() === '')) continue;   // blank lines hold nothing
      const rowNo = plan.firstRow + r;
      const values: DbValue[] = [];
      let bad: { error: string; field: string } | null = null;
      for (const c of cols) {
        const text = row[c.index] ?? '';
        let v: DbValue;
        if (c.field.type === 'autonumber') { values.push(null); continue; }
        const parsed = parseInput(c.field, text);
        if (!parsed.ok) { bad = { error: parsed.error.includes('out of range') ? 'Numeric Field Overflow' : 'Type Conversion Failure', field: c.field.name }; break; }
        v = parsed.value;
        if (v === null && c.field.type === 'yesno') v = 0;
        const rule = validateField(c.field, v);
        if (rule) { bad = { error: 'Validation Rule Violation', field: c.field.name }; break; }
        values.push(v);
      }
      if (!bad) {
        try {
          await tx.execute(sql, values);
          imported++;
          continue;
        } catch (e) {
          const { number, message } = parseDbError(e);
          bad = { error: number === 3022 || /UNIQUE|PRIMARY KEY/i.test(message) ? 'Key Violation' : shorten(message), field: '' };
        }
      }
      errors.push({ ...bad, row: rowNo });
    }
  });
  let errorsTable: string | undefined;
  if (errors.length) errorsTable = await writeErrors(vdb, schema, table, errors);
  return { table, imported, failed: errors.length, errorsTable };
}

async function writeErrors(vdb: VdbFile, schema: SchemaStore, table: string, errors: { error: string; field: string; row: number }[]): Promise<string> {
  const taken = [...await schema.tableNames(), ...(await vdb.objects('query')).map(o => o.name)];
  const base = `${table}_ImportErrors`;
  const name = taken.some(t => lc(t) === lc(base)) ? nextName(base, taken) : base;
  await schema.create({
    name,
    fields: [{ ...newField('Error', 'text'), size: 255 }, { ...newField('Field', 'text'), size: 64 }, { ...newField('Row', 'number'), numberSize: 'long' }],
    indexes: [],
  });
  await vdb.transaction(async tx => {
    for (const e of errors) await tx.execute(`INSERT INTO ${quote(name)} (Error, Field, Row) VALUES (?, ?, ?)`, [e.error, e.field, e.row]);
  });
  return name;
}

/** A table name for the file: its base name without extension, made valid, and not taken ("Customers", "Customers1"). */
export async function suggestTableName(path: string, schema: SchemaStore, vdb: VdbFile): Promise<string> {
  const base = (path.split(/[\\/]/).pop() ?? 'Table1').replace(/\.[^.]*$/, '');
  const clean = fieldNameFrom(base, 0).replace(/^\s+/, '') || 'Table1';
  return uniqueObjectName(clean, schema, vdb);
}

/** `name`, or `name1`, `name2` ... when a table or query already has it. */
export async function uniqueObjectName(name: string, schema: SchemaStore, vdb: VdbFile): Promise<string> {
  const taken = [...await schema.tableNames(), ...(await vdb.objects('query')).map(o => o.name)];
  return taken.some(t => lc(t) === lc(name)) ? nextName(name, taken) : name;
}
