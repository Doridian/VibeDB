// SQL for a TableDef: declared column types, defaults, constraints, CREATE TABLE / CREATE INDEX, and the way back (a data
// type from a declared type, for tables made by plain SQL).
//
// Declared types are picked for two readers. SQLite derives the column affinity from them (so a Memo is LONGTEXT, not
// MEMO, which would get NUMERIC affinity and turn "007" into 7). VibeBasic's recordsets derive the VB value kind from them
// (src/run/data/dbValues.ts fieldKind: DATETIME is a date, YESNO a Boolean, CURRENCY a Currency, VARCHAR(n) a String of n).

import {
  TEXT_SIZE_DEFAULT, TEXT_SIZE_MAX, normalizeField, primaryKey,
  type FieldDef, type NumberSize, type TableDef,
} from './types';
import { fieldRuleSql, tableRuleSql } from './ruleSql';

/** SQLite identifier quoting. */
export const q = (name: string): string => `"${name.replace(/"/g, '""')}"`;
/** SQLite string literal. */
export const lit = (s: string): string => `'${s.replace(/'/g, "''")}'`;

const NUMBER_DECL: Record<Exclude<NumberSize, 'decimal'>, string> = {
  // INT, not INTEGER: only a column declared exactly INTEGER becomes SQLite's rowid alias, which a Long Integer key must not be
  byte: 'TINYINT', integer: 'SMALLINT', long: 'INT', single: 'FLOAT', double: 'DOUBLE',
};

/** The declared SQLite type of a field. */
export function declType(f: FieldDef): string {
  switch (f.type) {
    case 'text': return `VARCHAR(${f.size ?? TEXT_SIZE_DEFAULT})`;
    case 'memo': return 'LONGTEXT';
    case 'hyperlink': return 'HYPERLINKTEXT';
    case 'number': {
      const s = f.numberSize ?? 'long';
      return s === 'decimal' ? `DECIMAL(${f.precision ?? 18},${f.scale ?? 0})` : NUMBER_DECL[s];
    }
    case 'datetime': return 'DATETIME';
    case 'currency': return 'CURRENCY';
    case 'autonumber': return 'INTEGER';
    case 'yesno': return 'YESNO';
    case 'ole': return 'BLOB';
  }
}

/** The field a column of declared type `decl` reads as (a table made by plain SQL). `autoIncrement`: it is the rowid alias. */
export function inferField(name: string, decl: string, o: { rowidAlias?: boolean; notNull?: boolean } = {}): FieldDef {
  const t = decl.toUpperCase().trim();
  const num = (numberSize: NumberSize, extra: Partial<FieldDef> = {}): FieldDef => ({ name, type: 'number', numberSize, ...extra });
  let f: FieldDef;
  if (o.rowidAlias) f = { name, type: 'autonumber' };
  else if (t === '') f = { name, type: 'text', size: TEXT_SIZE_MAX };
  else if (/BOOL|\bBIT\b|YESNO|LOGICAL/.test(t)) f = { name, type: 'yesno' };
  else if (/DATE|TIME/.test(t)) f = { name, type: 'datetime' };
  else if (/CURRENCY|MONEY/.test(t)) f = { name, type: 'currency' };
  else if (/HYPERLINK/.test(t)) f = { name, type: 'hyperlink' };
  else if (/TINYINT/.test(t)) f = num('byte');
  else if (/SMALLINT/.test(t)) f = num('integer');
  else if (/INT/.test(t)) f = num('long');
  else if (/MEMO|CLOB|LONGTEXT|^TEXT$/.test(t)) f = { name, type: 'memo' };
  else if (/CHAR|TEXT|STRING/.test(t)) {
    const m = /\((\d+)/.exec(t);
    f = { name, type: 'text', size: Math.min(TEXT_SIZE_MAX, m ? Number(m[1]) : TEXT_SIZE_MAX) };
  } else if (/BLOB|BINARY|IMAGE|OLE/.test(t)) f = { name, type: 'ole' };
  else if (/DEC|NUMERIC/.test(t)) {
    const m = /\((\d+)\s*(?:,\s*(\d+))?/.exec(t);
    f = num('decimal', { precision: m ? Number(m[1]) : 18, scale: m?.[2] ? Number(m[2]) : 0 });
  } else if (/FLOA|SINGLE/.test(t) && !/DOUB/.test(t)) f = num('single');
  else if (/REAL|DOUB|NUM/.test(t)) f = num('double');
  else f = { name, type: 'text', size: TEXT_SIZE_MAX };
  if (o.notNull && f.type !== 'autonumber') f.required = true;
  return normalizeField(f);
}

/** True when the declared type of a column still says `f`'s data type (so the stored metadata of the field applies). */
export function declMatches(f: FieldDef, decl: string, rowidAlias: boolean): boolean {
  if (f.type === 'autonumber') return true;   // a non-PK AutoNumber is a plain INTEGER column with a trigger
  if (rowidAlias) return false;
  return declType(normalizeField(f)).toUpperCase() === decl.toUpperCase().trim();
}

/**
 * The SQL default of a field's Default Value, or null when it has none SQLite can apply (an expression the classic engine
 * evaluates: those are applied by the forms and the datasheet).
 */
export function defaultSql(f: FieldDef): string | null {
  const v = f.defaultValue?.trim();
  if (!v) return f.type === 'yesno' ? '0' : null;
  const s = v.startsWith('=') ? v.slice(1).trim() : v;
  const l = s.toLowerCase();
  if (f.type === 'yesno') {
    if (['yes', 'true', 'on', '-1', '1'].includes(l)) return '1';
    if (['no', 'false', 'off', '0'].includes(l)) return '0';
    return '0';
  }
  if (l === 'date()') return "(date('now','localtime'))";
  if (l === 'now()') return "(datetime('now','localtime'))";
  if (l === 'time()') return "(time('now','localtime'))";
  if (l === 'null') return 'NULL';
  if (/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s)) {
    if (f.type === 'text' || f.type === 'memo' || f.type === 'hyperlink') return lit(s);   // 007 stays "007"
    return Number.isFinite(Number(s)) ? String(Number(s)) : null;
  }
  let m = /^"((?:[^"]|"")*)"$/.exec(s) ?? /^'((?:[^']|'')*)'$/.exec(s);
  if (m) return lit(m[1].replace(/""/g, '"').replace(/''/g, "'"));
  m = /^#([^#]+)#$/.exec(s);   // #2000-01-02# date literal
  if (m) return lit(m[1].trim());
  if (['true', 'yes', 'on'].includes(l)) return '-1';
  if (['false', 'no', 'off'].includes(l)) return '0';
  return null;
}

/** The single AutoNumber primary key column, which becomes SQLite's rowid alias (INTEGER PRIMARY KEY AUTOINCREMENT). */
export function rowidField(t: TableDef): FieldDef | undefined {
  const pk = primaryKey(t);
  if (!pk || pk.fields.length !== 1) return undefined;
  const f = t.fields.find(x => x.name.toLowerCase() === pk.fields[0].name.toLowerCase());
  return f?.type === 'autonumber' && !pk.fields[0].descending ? f : undefined;
}

function columnSql(f: FieldDef, rowid: FieldDef | undefined): string {
  if (f === rowid) return `${q(f.name)} INTEGER PRIMARY KEY AUTOINCREMENT`;
  const parts = [q(f.name), declType(f)];
  if (f.required || f.type === 'yesno') parts.push('NOT NULL');
  const d = defaultSql(f);
  if (d !== null) parts.push(`DEFAULT ${d}`);
  const checks: string[] = [];
  if (f.type === 'text') checks.push(`length(${q(f.name)}) <= ${f.size ?? TEXT_SIZE_DEFAULT}`);
  if ((f.type === 'text' || f.type === 'memo' || f.type === 'hyperlink') && f.allowZeroLength === false) checks.push(`${q(f.name)} <> ''`);
  if (f.type === 'number' && f.numberSize === 'byte') checks.push(`${q(f.name)} BETWEEN 0 AND 255`);
  if (f.type === 'number' && f.numberSize === 'integer') checks.push(`${q(f.name)} BETWEEN -32768 AND 32767`);
  if (f.type === 'number' && f.numberSize === 'long') checks.push(`${q(f.name)} BETWEEN -2147483648 AND 2147483647`);
  if (f.type === 'yesno') checks.push(`${q(f.name)} IN (0, 1, -1)`);
  const rule = fieldRuleSql(f);   // the Validation Rule, when it is a shape SQLite can check (NULL passes, as in the classic engine)
  if (rule) checks.push(`(${rule})`);
  // the constraint is named after the field, so an error can say which field broke it ("CHECK constraint failed: vdbf.Name")
  if (checks.length) parts.push(`CONSTRAINT ${q(fieldCheckName(f.name))} CHECK (${checks.join(' AND ')})`);
  return parts.join(' ');
}

/** CREATE TABLE for `t` under the name `as` (default: its own name); `extra`: more table constraints (foreign keys). */
export function createTableSql(t: TableDef, as = t.name, extra: readonly string[] = []): string {
  const rowid = rowidField(t);
  const cols = t.fields.map(f => columnSql(f, rowid));
  const pk = primaryKey(t);
  if (pk && !rowid) cols.push(`PRIMARY KEY (${pk.fields.map(x => q(x.name) + (x.descending ? ' DESC' : '')).join(', ')})`);
  const tableRule = tableRuleSql(t);
  if (tableRule) cols.push(`CONSTRAINT ${q(TABLE_CHECK_NAME)} CHECK (${tableRule})`);
  cols.push(...extra);
  return `CREATE TABLE ${q(as)} (\n  ${cols.join(',\n  ')}\n)`;
}

// Names of the SQLite objects VibeDB makes for a table. They are joined with '.', which table, field and index names may
// not contain, so two tables never get the same object name and the parts can be told apart again.

/** The SQLite name of one of a table's indexes ("vdbi.Customers.City"); unique in the database, as SQLite needs. */
export const indexSqlName = (table: string, index: string): string => `vdbi.${table}.${index}`;
/** The CHECK constraint of a field ("vdbf.Name"). */
export const fieldCheckName = (field: string): string => `vdbf.${field}`;

/** The CHECK constraint of a table's Validation Rule. */
export const TABLE_CHECK_NAME = 'vdbt.rule';

/** CREATE INDEX for every index except the primary key (which is part of the table). */
export function createIndexesSql(t: TableDef): string[] {
  return t.indexes.filter(ix => !ix.primary).map(ix => {
    const cols = ix.fields.map(x => q(x.name) + (x.descending ? ' DESC' : '')).join(', ');
    const where = ix.ignoreNulls ? ` WHERE ${ix.fields.map(x => `${q(x.name)} IS NOT NULL`).join(' AND ')}` : '';
    return `CREATE ${ix.unique ? 'UNIQUE ' : ''}INDEX ${q(indexSqlName(t.name, ix.name))} ON ${q(t.name)} (${cols})${where}`;
  });
}

/** The SQLite name of the trigger that numbers a non-key AutoNumber field. */
export const autoNumberTriggerName = (table: string): string => `vdbt.${table}.autonumber`;

/**
 * A non-key AutoNumber field (SQLite only numbers its rowid alias): a trigger gives a new row the next number. Null when
 * the table has no such field.
 */
export function autoNumberTriggerSql(t: TableDef): string | null {
  const f = t.fields.find(x => x.type === 'autonumber');
  if (!f || f === rowidField(t)) return null;
  return `CREATE TRIGGER ${q(autoNumberTriggerName(t.name))} AFTER INSERT ON ${q(t.name)} WHEN NEW.${q(f.name)} IS NULL BEGIN ` +
    `UPDATE ${q(t.name)} SET ${q(f.name)} = (SELECT IFNULL(MAX(${q(f.name)}), 0) + 1 FROM ${q(t.name)}) WHERE rowid = NEW.rowid; END`;
}

/** Every statement that makes `t` (table, indexes, trigger). */
export function createAllSql(t: TableDef): string[] {
  const trig = autoNumberTriggerSql(t);
  return [createTableSql(t), ...createIndexesSql(t), ...(trig ? [trig] : [])];
}

// -- validation ---------------------------------------------------------------------------------------------------------

/** Field and table names: up to 64 characters, no leading space, none of . ! ` [ ] or control characters. */
export function validName(name: string): boolean {
  // eslint-disable-next-line no-control-regex
  return name.length > 0 && name.length <= 64 && !name.startsWith(' ') && !/[.!`[\]\x00-\x1f]/.test(name);
}

/** The problems that keep `t` from being saved (empty when it can be). Messages read like the classic designer's. */
export function validateTableDef(t: TableDef): string[] {
  const errs: string[] = [];
  if (!validName(t.name)) errs.push(`'${t.name}' is not a valid table name.`);
  if (t.name.toLowerCase().startsWith('vdb_') || t.name.toLowerCase().startsWith('sqlite_')) errs.push(`Table names may not start with '${t.name.slice(0, t.name.indexOf('_') + 1)}'.`);
  if (!t.fields.length) errs.push('A table needs at least one field.');
  const seen = new Set<string>();
  for (const f of t.fields) {
    if (!validName(f.name)) errs.push(`'${f.name}' is not a valid field name.`);
    const l = f.name.toLowerCase();
    if (seen.has(l)) errs.push(`The field name '${f.name}' is used more than once.`);
    seen.add(l);
    if (f.type === 'text' && f.size !== undefined && (f.size < 1 || f.size > TEXT_SIZE_MAX || !Number.isInteger(f.size))) {
      errs.push(`The Field Size of '${f.name}' must be a whole number from 1 to ${TEXT_SIZE_MAX}.`);
    }
    if (f.type === 'number' && f.numberSize === 'decimal') {
      const p = f.precision ?? 18, s = f.scale ?? 0;
      if (p < 1 || p > 28 || s < 0 || s > p) errs.push(`The precision and scale of '${f.name}' must satisfy 1 <= precision <= 28 and 0 <= scale <= precision.`);
    }
  }
  if (t.fields.filter(f => f.type === 'autonumber').length > 1) errs.push('A table can have only one AutoNumber field.');
  if (t.indexes.filter(i => i.primary).length > 1) errs.push('A table can have only one primary key.');
  const ixNames = new Set<string>();
  for (const ix of t.indexes) {
    if (!ix.name || ix.name.length > 64 || ix.name.includes('.')) errs.push(`'${ix.name}' is not a valid index name.`);
    if (ixNames.has(ix.name.toLowerCase())) errs.push(`The index name '${ix.name}' is used more than once.`);
    ixNames.add(ix.name.toLowerCase());
    if (!ix.fields.length) errs.push(`The index '${ix.name}' has no fields.`);
    if (ix.fields.length > 10) errs.push(`The index '${ix.name}' has more than 10 fields.`);
    for (const x of ix.fields) if (!seen.has(x.name.toLowerCase())) errs.push(`The index '${ix.name}' refers to a field '${x.name}' that does not exist.`);
    if (ix.primary) {
      for (const x of ix.fields) {
        const f = t.fields.find(y => y.name.toLowerCase() === x.name.toLowerCase());
        if (f && (f.type === 'memo' || f.type === 'ole' || f.type === 'hyperlink')) errs.push(`A ${f.type === 'ole' ? 'OLE Object' : f.type === 'memo' ? 'Memo' : 'Hyperlink'} field cannot be part of the primary key.`);
      }
    }
  }
  return errs;
}

