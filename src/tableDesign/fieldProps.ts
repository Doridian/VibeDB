// The properties the lower pane shows for a field, as data: which ones a Data Type has, how each reads from and writes
// to a FieldDef, and its hint. The view only draws them, so the rules live here and are testable without a DOM.

import {
  NUMBER_SIZES, NUMBER_SIZE_LABEL, TEXT_SIZE_MAX, type DataType, type FieldDef, type LookupProps, type NumberSize,
} from '../schema/types';
import { ruleProblem } from '../schema/fieldValues';
import type { DesignModel, Indexed } from './designModel';

export interface PropSpec {
  id: string;
  label: string;
  /** A drop-down list; without it the property is a plain text box. */
  items?: string[];
  /** The list only suggests (typing other text is allowed). */
  editable?: boolean;
  hint: string;
  read(m: DesignModel, i: number): string;
  /** Applies typed text; returns a message when it is not acceptable (and changes nothing). */
  write(m: DesignModel, i: number, text: string): string | null;
  /** Judges text while it is typed (nothing is changed); the message is what leaving the box would say. */
  check?(text: string, m: DesignModel, i: number): string | null;
}

const NUMERIC_FORMATS = ['General Number', 'Currency', 'Fixed', 'Standard', 'Percent', 'Scientific'];
const DATE_FORMATS = ['General Date', 'Long Date', 'Medium Date', 'Short Date', 'Long Time', 'Medium Time', 'Short Time'];
const YESNO_FORMATS = ['Yes/No', 'True/False', 'On/Off'];
const TEXT_FORMATS = ['>', '<'];

/** The named formats of a Data Type (a text format such as ">" is free text, these are only suggestions). */
export function formatsFor(type: DataType): string[] {
  switch (type) {
    case 'number': case 'currency': case 'autonumber': return NUMERIC_FORMATS;
    case 'datetime': return DATE_FORMATS;
    case 'yesno': return YESNO_FORMATS;
    case 'text': case 'memo': case 'hyperlink': return TEXT_FORMATS;
    default: return [];
  }
}

const YES_NO = ['Yes', 'No'];
const INDEXED_LABEL: Record<Indexed, string> = { no: 'No', duplicates: 'Yes (Duplicates OK)', unique: 'Yes (No Duplicates)' };
const DECIMALS = ['Auto', ...Array.from({ length: 16 }, (_, n) => String(n))];

const field = (m: DesignModel, i: number): FieldDef => m.fields[i];
const yn = (b: boolean | undefined) => (b ? 'Yes' : 'No');

/** Text that must pass `problem`: textProp judges it while typing (check) and on leaving (write). */
const checked = (problem: (text: string) => string | null): Partial<PropSpec> => ({ check: problem });

/** A default value is an expression: quotes must pair up and brackets close. */
function defaultProblem(text: string): string | null {
  const t = text.trim();
  if (!t) return null;
  if ((t.match(/"/g) ?? []).length % 2) return 'The Default Value has a quotation mark without its partner.';
  let depth = 0;
  for (const ch of t.replace(/"[^"]*"/g, '')) depth += ch === '(' ? 1 : ch === ')' ? -1 : 0;
  return depth ? 'The Default Value has unbalanced parentheses.' : null;
}

/** A text property stored as-is under `key` ('' clears it). */
function textProp(id: string, label: string, key: 'format' | 'inputMask' | 'caption' | 'defaultValue' | 'validationRule' | 'validationText', hint: string, o: Partial<PropSpec> = {}): PropSpec {
  return {
    id, label, hint,
    read: (m, i) => field(m, i)[key] ?? '',
    write: (m, i, t) => {
      const p = o.check?.(t, m, i);
      if (p) return p;
      m.patch(i, { [key]: t === '' ? undefined : t });
      return null;
    },
    ...o,
  };
}

function boolProp(id: string, label: string, key: 'required' | 'allowZeroLength', hint: string): PropSpec {
  return {
    id, label, hint, items: YES_NO,
    read: (m, i) => yn(field(m, i)[key]),
    write: (m, i, t) => { m.patch(i, { [key]: t === 'Yes' ? true : undefined }); return null; },
  };
}

/** A whole number in [min, max] or a message. */
function whole(text: string, label: string, min: number, max: number): number | string {
  const n = Number(text);
  return text.trim() !== '' && Number.isInteger(n) && n >= min && n <= max ? n : `${label} must be a whole number from ${min} to ${max}.`;
}

const SIZE_HINT = 'The maximum number of characters you can enter in the field. The largest setting you can enter is 255.';

function sizeProp(f: FieldDef): PropSpec | null {
  if (f.type === 'text') {
    return {
      id: 'size', label: 'Field Size', hint: SIZE_HINT,
      read: (m, i) => String(field(m, i).size ?? ''),
      check: t => { const n = whole(t, 'The Field Size', 1, TEXT_SIZE_MAX); return typeof n === 'string' ? n : null; },
      write: (m, i, t) => {
        const n = whole(t, 'The Field Size', 1, TEXT_SIZE_MAX);
        if (typeof n === 'string') return n;
        m.patch(i, { size: n });
        return null;
      },
    };
  }
  if (f.type !== 'number') return null;
  const labels = NUMBER_SIZES.map(s => NUMBER_SIZE_LABEL[s]);
  return {
    id: 'numberSize', label: 'Field Size', items: labels, hint: 'The kind of number the field holds, which decides its range and how much room it takes.',
    read: (m, i) => NUMBER_SIZE_LABEL[field(m, i).numberSize ?? 'long'],
    write: (m, i, t) => {
      const size = NUMBER_SIZES.find(s => NUMBER_SIZE_LABEL[s] === t) as NumberSize | undefined;
      if (!size) return 'Choose one of the sizes in the list.';
      m.patch(i, { numberSize: size, precision: undefined, scale: undefined });
      return null;
    },
  };
}

/** Precision 1-28; Scale 0-28 and not more than the Precision. */
function decimalProblem(id: 'precision' | 'scale', text: string, label: string, lo: number, hi: number, f: FieldDef): string | null {
  const n = whole(text, `The ${label}`, lo, hi);
  if (typeof n === 'string') return n;
  if (id === 'scale' && n > (f.precision ?? 18)) return 'The Scale cannot be larger than the Precision.';
  if (id === 'precision' && n < (f.scale ?? 0)) return 'The Precision cannot be smaller than the Scale.';
  return null;
}

function decimalProps(f: FieldDef): PropSpec[] {
  if (f.type !== 'number' || f.numberSize !== 'decimal') return [];
  const part = (id: 'precision' | 'scale', label: string, lo: number, hi: number, hint: string): PropSpec => ({
    id, label, hint,
    read: (m, i) => String(field(m, i)[id] ?? ''),
    check: (t, m, i) => decimalProblem(id, t, label, lo, hi, field(m, i)),
    write: (m, i, t) => {
      const p = decimalProblem(id, t, label, lo, hi, field(m, i));
      if (p) return p;
      m.patch(i, { [id]: Number(t) });
      return null;
    },
  });
  return [
    part('precision', 'Precision', 1, 28, 'The maximum number of digits the field can hold, before and after the decimal point (1 to 28).'),
    part('scale', 'Scale', 0, 28, 'The number of digits to the right of the decimal point (0 up to the precision).'),
  ];
}

function formatProp(f: FieldDef): PropSpec | null {
  const items = formatsFor(f.type);
  if (!items.length) return null;
  const hints: Partial<Record<DataType, string>> = {
    yesno: 'Select a predefined format or enter a custom format. Yes/No shows -1 as Yes and 0 as No.',
    datetime: 'Select a predefined format or enter a custom format for how dates and times are displayed.',
  };
  return textProp('format', 'Format', 'format',
    hints[f.type] ?? 'Select a predefined format or enter a custom format for how the data is displayed.', { items, editable: true });
}

function decimalPlacesProp(f: FieldDef): PropSpec | null {
  if (f.type !== 'number' && f.type !== 'currency') return null;
  return {
    id: 'decimalPlaces', label: 'Decimal Places', items: DECIMALS, editable: false,
    hint: 'Select the number of digits to the right of the decimal point that are displayed. Auto uses the format.',
    read: (m, i) => { const d = field(m, i).decimalPlaces; return d === undefined || d === 'auto' ? 'Auto' : String(d); },
    write: (m, i, t) => { m.patch(i, { decimalPlaces: t === 'Auto' ? undefined : Number(t) }); return null; },
  };
}

const INDEXABLE: readonly DataType[] = ['text', 'memo', 'hyperlink', 'number', 'datetime', 'currency', 'autonumber', 'yesno'];

function indexedProp(f: FieldDef): PropSpec | null {
  if (!INDEXABLE.includes(f.type)) return null;
  const modes = Object.keys(INDEXED_LABEL) as Indexed[];
  return {
    id: 'indexed', label: 'Indexed', items: modes.map(k => INDEXED_LABEL[k]),
    hint: 'Speeds up searching and sorting on this field. Choose "Yes (No Duplicates)" to also forbid two records with the same value.',
    read: (m, i) => INDEXED_LABEL[m.indexed(i)],
    write: (m, i, t) => {
      const mode = modes.find(k => INDEXED_LABEL[k] === t);
      if (!mode) return 'Choose one of the settings in the list.';
      if (m.indexedLocked(i)) return 'This field is the primary key. Use the Primary Key button to change the key.';
      m.setIndexed(i, mode);
      return null;
    },
  };
}

/** The General tab's properties for field `f`, in the classic order. */
export function generalProps(f: FieldDef): PropSpec[] {
  const t = f.type;
  const list: (PropSpec | null)[] = [
    sizeProp(f), ...decimalProps(f), formatProp(f), decimalPlacesProp(f),
    ['text', 'number', 'datetime', 'currency', 'yesno', 'hyperlink'].includes(t)
      ? textProp('inputMask', 'Input Mask', 'inputMask', 'Enter a pattern that data entered in this field must follow. VibeDB stores it but does not enforce it.') : null,
    textProp('caption', 'Caption', 'caption', 'Enter a label for the field. It appears in datasheet column headings and forms. Press F1 for help on captions.'),
    t === 'autonumber' || t === 'ole' ? null
      : textProp('defaultValue', 'Default Value', 'defaultValue', 'Enter a value that is entered automatically in this field in new records, such as 0, "Unknown", Date() or Now().', checked(defaultProblem)),
    t === 'autonumber' || t === 'ole' ? null
      : textProp('validationRule', 'Validation Rule', 'validationRule', 'Enter an expression that limits the values that can be entered in the field, such as >=0 or Like "A*".', checked(t => (t.trim() ? ruleProblem(t, true) : null))),
    t === 'autonumber' || t === 'ole' ? null
      : textProp('validationText', 'Validation Text', 'validationText', 'Enter the message to display when the value entered breaks the Validation Rule.'),
    t === 'autonumber' || t === 'yesno' ? null : boolProp('required', 'Required', 'required', 'Select Yes to demand a value in this field of every record.'),
    ['text', 'memo', 'hyperlink'].includes(t)
      ? boolProp('allowZeroLength', 'Allow Zero Length', 'allowZeroLength', 'Select Yes to allow an empty string ("") as a valid entry. Otherwise only Null stands for "nothing".') : null,
    indexedProp(f),
  ];
  return list.filter((p): p is PropSpec => p !== null);
}

// -- the Lookup tab ---------------------------------------------------------------------------------------------------

const CONTROL_LABEL: Record<LookupProps['displayControl'], string> = {
  textbox: 'Text Box', listbox: 'List Box', combobox: 'Combo Box', checkbox: 'Check Box',
};

/** Fields that can show their data through a list. */
export const lookupAble = (t: DataType): boolean => ['text', 'number', 'yesno', 'currency', 'datetime', 'autonumber'].includes(t);

const controlOf = (f: FieldDef): LookupProps['displayControl'] => f.lookup?.displayControl ?? (f.type === 'yesno' ? 'checkbox' : 'textbox');

/** What a new list or combo box starts with (the classic defaults). */
const LIST_DEFAULTS: Omit<LookupProps, 'displayControl'> = {
  rowSourceType: 'table', rowSource: '', boundColumn: 1, columnCount: 1, columnHeads: false, listRows: 8, listWidth: 'Auto', limitToList: false,
};

function lookupPatch(m: DesignModel, i: number, props: Partial<LookupProps>): void {
  const cur = field(m, i).lookup ?? { displayControl: 'textbox' };
  m.patch(i, { lookup: { ...cur, ...props } });
}

function lookupText(id: string, label: string, key: 'rowSource' | 'columnWidths' | 'listWidth', hint: string, o: Partial<PropSpec> = {}): PropSpec {
  return {
    id, label, hint,
    read: (m, i) => field(m, i).lookup?.[key] ?? '',
    write: (m, i, t) => { lookupPatch(m, i, { [key]: t }); return null; },
    ...o,
  };
}

function lookupNumber(id: string, label: string, key: 'boundColumn' | 'columnCount' | 'listRows', hint: string, min: number, max: number): PropSpec {
  return {
    id, label, hint,
    read: (m, i) => String(field(m, i).lookup?.[key] ?? ''),
    check: t => { const n = whole(t, label, min, max); return typeof n === 'string' ? n : null; },
    write: (m, i, t) => {
      const n = whole(t, label, min, max);
      if (typeof n === 'string') return n;
      lookupPatch(m, i, { [key]: n });
      return null;
    },
  };
}

function lookupBool(id: string, label: string, key: 'columnHeads' | 'limitToList', hint: string): PropSpec {
  return {
    id, label, hint, items: YES_NO,
    read: (m, i) => yn(field(m, i).lookup?.[key]),
    write: (m, i, t) => { lookupPatch(m, i, { [key]: t === 'Yes' }); return null; },
  };
}

/** The Lookup tab's properties; `tables` are the names offered for a Row Source of type Table/Query. */
export function lookupProps(f: FieldDef, tables: string[]): PropSpec[] {
  if (!lookupAble(f.type)) return [];
  const controls: LookupProps['displayControl'][] = f.type === 'yesno' ? ['checkbox', 'textbox', 'combobox'] : ['textbox', 'listbox', 'combobox'];
  const display: PropSpec = {
    id: 'displayControl', label: 'Display Control', items: controls.map(c => CONTROL_LABEL[c]),
    hint: 'Select the type of control used to display this field in datasheets and in forms made from it.',
    read: (m, i) => CONTROL_LABEL[controlOf(field(m, i))],
    write: (m, i, t) => {
      const c = (Object.keys(CONTROL_LABEL) as LookupProps['displayControl'][]).find(k => CONTROL_LABEL[k] === t);
      if (!c) return 'Choose one of the controls in the list.';
      const plain = c === (field(m, i).type === 'yesno' ? 'checkbox' : 'textbox');
      if (plain) m.patch(i, { lookup: undefined });
      else m.patch(i, { lookup: { ...LIST_DEFAULTS, ...field(m, i).lookup, displayControl: c } });
      return null;
    },
  };
  const control = controlOf(f);
  if (control !== 'listbox' && control !== 'combobox') return [display];
  const values = f.lookup?.rowSourceType === 'values';
  const list: PropSpec[] = [
    display,
    {
      id: 'rowSourceType', label: 'Row Source Type', items: ['Table/Query', 'Value List'],
      hint: 'Select Table/Query to fill the list from a table or a query, or Value List to type the entries.',
      read: (m, i) => (field(m, i).lookup?.rowSourceType === 'values' ? 'Value List' : 'Table/Query'),
      write: (m, i, t) => { lookupPatch(m, i, { rowSourceType: t === 'Value List' ? 'values' : 'table', rowSource: '' }); return null; },
    },
    lookupText('rowSource', 'Row Source', 'rowSource',
      values ? 'Enter the entries separated by semicolons, such as Red;Green;Blue.' : 'Enter a table or query name, or a SELECT statement, that supplies the list.',
      values ? {} : { items: tables, editable: true }),
    lookupNumber('boundColumn', 'Bound Column', 'boundColumn', 'The column of the list whose value is stored in the field.', 1, 99),
    lookupNumber('columnCount', 'Column Count', 'columnCount', 'The number of columns shown in the list.', 1, 99),
    lookupBool('columnHeads', 'Column Heads', 'columnHeads', 'Select Yes to show the column headings in the list.'),
    lookupText('columnWidths', 'Column Widths', 'columnWidths', 'Enter the width of each column separated by semicolons. A width of 0 hides a column.'),
  ];
  if (control === 'combobox') {
    list.push(
      lookupNumber('listRows', 'List Rows', 'listRows', 'The maximum number of rows shown when the list drops down.', 1, 255),
      lookupText('listWidth', 'List Width', 'listWidth', 'The width of the drop-down list. Auto makes it as wide as the combo box.'),
    );
  }
  list.push(lookupBool('limitToList', 'Limit To List', 'limitToList', 'Select Yes to accept only values that are in the list.'));
  return list;
}

/** Shown when the pane has nothing for the field. */
export const NO_LOOKUP_TEXT = 'Lookup properties are not available for this data type.';
