// The table model of a .vdb: field data types and their properties, indexes, and table properties.
//
// SQLite holds the structure (columns, primary key, indexes, NOT NULL); vdb_tabledefs holds what SQLite cannot express
// (Caption, Format, Input Mask, Validation Rule, Lookup ...). A TableDef is both merged (see schemaStore.ts).

export type DataType = 'text' | 'memo' | 'number' | 'datetime' | 'currency' | 'autonumber' | 'yesno' | 'ole' | 'hyperlink';
export type NumberSize = 'byte' | 'integer' | 'long' | 'single' | 'double' | 'decimal';

export const DATA_TYPES: readonly DataType[] = ['text', 'memo', 'number', 'datetime', 'currency', 'autonumber', 'yesno', 'ole', 'hyperlink'];
export const NUMBER_SIZES: readonly NumberSize[] = ['byte', 'integer', 'long', 'single', 'double', 'decimal'];

/** The names the Table Design view shows. */
export const DATA_TYPE_LABEL: Record<DataType, string> = {
  text: 'Text', memo: 'Memo', number: 'Number', datetime: 'Date/Time', currency: 'Currency', autonumber: 'AutoNumber',
  yesno: 'Yes/No', ole: 'OLE Object', hyperlink: 'Hyperlink',
};
export const NUMBER_SIZE_LABEL: Record<NumberSize, string> = {
  byte: 'Byte', integer: 'Integer', long: 'Long Integer', single: 'Single', double: 'Double', decimal: 'Decimal',
};

export const TEXT_SIZE_DEFAULT = 50;
export const TEXT_SIZE_MAX = 255;

/** The Lookup tab of a field. */
export interface LookupProps {
  displayControl: 'textbox' | 'listbox' | 'combobox' | 'checkbox';
  rowSourceType?: 'table' | 'values';
  /** A table or query name, SQL, or (for 'values') "a;b;c". */
  rowSource?: string;
  boundColumn?: number;
  columnCount?: number;
  columnHeads?: boolean;
  /** Twips per column, ";"-separated as in the classic property ("0;1440"). */
  columnWidths?: string;
  listRows?: number;
  listWidth?: string;
  limitToList?: boolean;
}

export interface FieldDef {
  name: string;
  type: DataType;
  /** Text: 1-255 characters. Number: the Field Size. */
  size?: number;
  numberSize?: NumberSize;
  /** Decimal: precision and scale. */
  precision?: number;
  scale?: number;
  /** Not null. */
  required?: boolean;
  /** Text, Memo, Hyperlink: '' allowed (otherwise only Null stands for "nothing"). */
  allowZeroLength?: boolean;
  /** An expression as typed: 0, "abc", Date(), Now(), True ... */
  defaultValue?: string;
  validationRule?: string;
  validationText?: string;
  caption?: string;
  description?: string;
  format?: string;
  /** 'auto' or 0-15. */
  decimalPlaces?: 'auto' | number;
  inputMask?: string;
  lookup?: LookupProps;
  /**
   * Only while altering a table: the column of the current table this field takes its data from (a renamed field keeps
   * its data). Absent on a field that is new. Never stored.
   */
  sourceName?: string;
}

export interface IndexField { name: string; descending?: boolean }

export interface IndexDef {
  /** The name shown in the Indexes window ("PrimaryKey", or the field name for a field's Indexed property). */
  name: string;
  fields: IndexField[];
  primary?: boolean;
  unique?: boolean;
  ignoreNulls?: boolean;
}

/** How the Datasheet view shows a table (saved with the table, never part of its SQL structure). */
export interface DatasheetLayout {
  /** Column widths in pixels by field name. */
  widths?: Record<string, number>;
  /** Hidden field names. */
  hidden?: string[];
  /** Frozen field names (kept at the left, in this order). */
  frozen?: string[];
}

export interface TableDef {
  name: string;
  fields: FieldDef[];
  /** Includes the primary key (primary: true) when there is one. */
  indexes: IndexDef[];
  description?: string;
  validationRule?: string;
  validationText?: string;
  datasheet?: DatasheetLayout;
}

/** The primary key index, if any. */
export const primaryKey = (t: TableDef): IndexDef | undefined => t.indexes.find(i => i.primary);

/** The Indexed property of a field: an index on that field alone. */
export function fieldIndexed(t: TableDef, field: string): 'no' | 'duplicates' | 'unique' {
  const l = field.toLowerCase();
  const ix = t.indexes.find(i => i.fields.length === 1 && i.fields[0].name.toLowerCase() === l);
  if (!ix) return 'no';
  return ix.unique || ix.primary ? 'unique' : 'duplicates';
}

/** A new field of `type` with the classic defaults (Text 50, Number Long Integer, Yes/No defaulting to No ...). */
export function newField(name: string, type: DataType = 'text'): FieldDef {
  const f: FieldDef = { name, type };
  switch (type) {
    case 'text': f.size = TEXT_SIZE_DEFAULT; break;
    case 'number': f.numberSize = 'long'; f.defaultValue = '0'; break;
    case 'currency': f.defaultValue = '0'; break;
    case 'yesno': f.defaultValue = 'No'; f.format = 'Yes/No'; break;
    case 'datetime': break;
    case 'autonumber': break;
  }
  return f;
}

/** Field properties that do not apply to `type` are removed (a Text field turned into a Number loses its size ...). */
export function normalizeField(f: FieldDef): FieldDef {
  const out: FieldDef = { ...f };
  if (out.type !== 'text') delete out.size;
  if (out.type === 'text') out.size = Math.max(1, Math.min(TEXT_SIZE_MAX, Math.round(out.size ?? TEXT_SIZE_DEFAULT)));
  if (out.type !== 'number') { delete out.numberSize; delete out.precision; delete out.scale; }
  if (out.type === 'number') out.numberSize ??= 'long';
  if (out.type !== 'number' || out.numberSize !== 'decimal') { delete out.precision; delete out.scale; }
  if (out.type === 'number' && out.numberSize === 'decimal') { out.precision ??= 18; out.scale ??= 0; }
  if (!['text', 'memo', 'hyperlink'].includes(out.type)) delete out.allowZeroLength;
  if (out.type === 'autonumber' || out.type === 'ole') { delete out.defaultValue; delete out.validationRule; delete out.validationText; }
  if (out.type === 'autonumber') delete out.required;
  if (!['number', 'currency'].includes(out.type)) delete out.decimalPlaces;
  if (!['text', 'number', 'yesno', 'currency', 'datetime', 'autonumber'].includes(out.type)) delete out.lookup;
  return out;
}
