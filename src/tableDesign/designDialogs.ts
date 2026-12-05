// The two dialogs of the Table Design view: Indexes (index name / field name / sort order, with Primary, Unique and
// Ignore Nulls for the selected index) and the table's own properties.

import { createCombo } from '@vb/ui98/combo';
import { h } from '@vb/ui98/dom';
import { messageBox98, showDialog98 } from '@vb/ui98/dialogs';
import type { IndexDef } from '../schema/types';

const TITLE = 'VibeDB';
const BLANK_ROWS = 6;

/** One line of the Indexes window: an index starts at a line with a name; lines without a name continue it. */
interface IndexRow {
  name: string;
  field: string;
  descending: boolean;
  /** Only meaningful on the first line of an index. */
  primary: boolean;
  unique: boolean;
  ignoreNulls: boolean;
}

const blankRow = (): IndexRow => ({ name: '', field: '', descending: false, primary: false, unique: false, ignoreNulls: false });

export function rowsOf(indexes: IndexDef[]): IndexRow[] {
  return indexes.flatMap(ix => ix.fields.map((x, k) => ({
    name: k === 0 ? ix.name : '', field: x.name, descending: !!x.descending,
    primary: !!ix.primary, unique: !!ix.unique, ignoreNulls: !!ix.ignoreNulls,
  })));
}

/** The indexes the lines describe (lines with neither name nor field are ignored). */
export function indexesOf(rows: IndexRow[]): IndexDef[] {
  const out: IndexDef[] = [];
  for (const r of rows) {
    if (r.name) {
      const ix: IndexDef = { name: r.name, fields: [] };
      if (r.primary) ix.primary = true;
      if (r.unique || r.primary) ix.unique = true;
      if (r.ignoreNulls) ix.ignoreNulls = true;
      out.push(ix);
    }
    const cur = out[out.length - 1];
    if (r.field && cur) cur.fields.push({ name: r.field, ...(r.descending ? { descending: true } : {}) });
  }
  return out;
}

export interface IndexesDialogOptions {
  fieldNames: string[];
  indexes: IndexDef[];
  /** Problems with a candidate list of indexes (empty when fine). */
  validate(indexes: IndexDef[]): string[];
}

/** Shows the Indexes dialog; resolves with the edited indexes, or null when cancelled. Problems are shown and the dialog comes back. */
export async function indexesDialog(doc: Document, o: IndexesDialogOptions): Promise<IndexDef[] | null> {
  const rows = [...rowsOf(o.indexes)];
  while (rows.length < BLANK_ROWS + o.indexes.length) rows.push(blankRow());
  let current = 0;
  for (;;) {
    const ok = await showIndexes(doc, rows, o.fieldNames, () => current, c => { current = c; });
    if (!ok) return null;
    const result = indexesOf(rows);
    const problems = o.validate(result);
    if (!problems.length) return result;
    await messageBox98(doc, { prompt: problems.join('\n'), title: TITLE, buttons: 48 });
  }
}

async function showIndexes(
  doc: Document, rows: IndexRow[], fieldNames: string[], getCurrent: () => number, setCurrent: (i: number) => void,
): Promise<boolean> {
  const body = h('tbody');
  const flags = {
    primary: h('input', { type: 'checkbox' }),
    unique: h('input', { type: 'checkbox' }),
    ignoreNulls: h('input', { type: 'checkbox' }),
  };
  /** The line that starts the index `i` belongs to. */
  const leader = (i: number) => { let k = i; while (k > 0 && !rows[k].name) k--; return rows[k]; };
  const syncFlags = () => {
    const lead = leader(getCurrent());
    for (const [k, box] of Object.entries(flags) as ['primary' | 'unique' | 'ignoreNulls', HTMLInputElement][]) {
      box.checked = lead[k];
      box.disabled = !lead.name || (k === 'unique' && lead.primary);
    }
    for (const [i, tr] of [...body.rows].entries()) tr.classList.toggle('current', i === getCurrent());
  };
  const flagChange = (k: 'primary' | 'unique' | 'ignoreNulls') => () => {
    const lead = leader(getCurrent());
    lead[k] = flags[k].checked;
    if (k === 'primary' && lead.primary) {
      for (const r of rows) if (r !== lead) r.primary = false;
      lead.unique = true;
    }
    syncFlags();
  };
  for (const k of Object.keys(flags) as (keyof typeof flags)[]) flags[k].addEventListener('change', flagChange(k));

  rows.forEach((r, i) => {
    const name = h('input', { type: 'text', class: 'td-in', value: r.name });
    name.addEventListener('change', () => { r.name = name.value.trim(); syncFlags(); });
    const field = createCombo({ items: ['', ...fieldNames], value: r.field, onChange: v => { r.field = v; } });
    const sort = createCombo({ items: ['Ascending', 'Descending'], value: r.descending ? 'Descending' : 'Ascending', onChange: v => { r.descending = v === 'Descending'; } });
    const tr = h('tr', {}, h('td', {}, name), h('td', {}, field.el), h('td', {}, sort.el));
    tr.addEventListener('focusin', () => { setCurrent(i); syncFlags(); });
    body.append(tr);
  });
  syncFlags();

  const grid = h('table', { class: 'td-ix-grid' },
    h('thead', {}, h('tr', {}, h('th', {}, 'Index Name'), h('th', {}, 'Field Name'), h('th', {}, 'Sort Order'))), body);
  const box = (label: string, input: HTMLInputElement) => h('label', { class: 'td-ix-flag' }, input, label);
  const props = h('div', { class: 'td-ix-props' },
    h('div', { class: 'td-ix-props-title' }, 'Index Properties'),
    box('Primary', flags.primary), box('Unique', flags.unique), box('Ignore Nulls', flags.ignoreNulls));
  const content = h('div', { class: 'td-ix' }, h('div', { class: 'td-ix-scroll' }, grid), props);
  const v = await showDialog98(doc, {
    title: 'Indexes', content, resizable: true, placeKey: 'td-indexes',
    buttons: [{ label: 'OK', value: 'ok', default: true }, { label: 'Cancel', value: 'cancel', cancel: true }],
  });
  return v === 'ok';
}

export interface TableProps { description: string; validationRule: string; validationText: string }

/** The table's Properties dialog; null when cancelled. */
export async function tablePropertiesDialog(doc: Document, cur: TableProps): Promise<TableProps | null> {
  const field = (label: string, value: string, focus = false) => {
    const input = h('input', { type: 'text', class: 'td-in', value, ...(focus ? { 'data-autofocus': '' } : {}) });
    return { input, row: h('label', { class: 'td-tp-row' }, h('span', {}, label), input) };
  };
  const d = field('Description', cur.description, true);
  const r = field('Validation Rule', cur.validationRule);
  const t = field('Validation Text', cur.validationText);
  const content = h('div', { class: 'td-tp' }, d.row, r.row, t.row);
  const v = await showDialog98(doc, {
    title: 'Table Properties', content,
    buttons: [{ label: 'OK', value: 'ok', default: true }, { label: 'Cancel', value: 'cancel', cancel: true }],
  });
  return v === 'ok' ? { description: d.input.value, validationRule: r.input.value, validationText: t.input.value } : null;
}
