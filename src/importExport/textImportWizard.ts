// The Text Import Wizard: delimiter and text qualifier with a preview, new or existing table, field names and types,
// primary key, table name. One Win98 dialog whose pages are swapped (Cancel / Back / Next / Finish), like the Table Wizard.
// It only gathers the answers: the caller runs the ImportPlan it returns (importText).

import { createCombo } from '@vb/ui98/combo';
import { h } from '@vb/ui98/dom';
import { messageBox98, showDialog98 } from '@vb/ui98/dialogs';
import { parseDelimited, sniffDelimiter, type DelimitedFormat } from './csv';
import { checkbox, previewGrid, radio, textInput, topDialogButtons } from './dialogKit';
import type { SchemaStore } from '../schema/schemaStore';
import {
  TYPE_CHOICES, fieldNameFrom, inferColumns, planAppend, planProblems, suggestTableName, toTextTable, typeLabel, withType,
  type ImportColumn, type ImportPlan, type KeyChoice, type TextTable,
} from './textImport';
import type { VdbFile } from '../db/vdbFile';

const TITLE = 'Import Text Wizard';
const lc = (s: string) => s.toLowerCase();
const PREVIEW_ROWS = 40;

type Page = 'format' | 'where' | 'fields' | 'key' | 'name';
type DelimKind = 'comma' | 'tab' | 'semicolon' | 'space' | 'other';
const DELIM_CHAR: Record<Exclude<DelimKind, 'other'>, string> = { comma: ',', tab: '\t', semicolon: ';', space: ' ' };
const QUALIFIERS = ['"', "'", '{none}'];
const INDEXED = ['No', 'Yes (Duplicates OK)', 'Yes (No Duplicates)'];

export interface TextImportOptions {
  doc: Document;
  /** The file's text. */
  text: string;
  /** Its path (the table is named after it). */
  path: string;
  vdb: VdbFile;
  schema: SchemaStore;
}

/** Runs the wizard; the plan to import, or null when cancelled. */
export async function runTextImportWizard(o: TextImportOptions): Promise<ImportPlan | null> {
  const sniffed = sniffDelimiter(o.text);
  let kind: DelimKind = sniffed === '\t' ? 'tab' : sniffed === ';' ? 'semicolon' : 'comma';
  let other = '';
  let qualifier = '"';
  let firstRowNames = true;
  let rows: string[][] = [];
  let table: TextTable = { names: [], data: [], firstRow: 1 };
  let columns: ImportColumn[] = [];
  let sel = 0;
  let append = false;
  const tableNames = await o.schema.tableNames();
  let existing = tableNames[0] ?? '';
  let key: KeyChoice = { kind: 'auto' };
  let keyField = '';
  let name = await suggestTableName(o.path, o.schema, o.vdb);
  let page: Page = 'format';

  const format = (): DelimitedFormat => ({ delimiter: kind === 'other' ? (other[0] ?? ',') : DELIM_CHAR[kind], qualifier: qualifier === '{none}' ? '' : qualifier });
  const reparse = () => {
    rows = parseDelimited(o.text, format());
    table = toTextTable(rows, firstRowNames);
    columns = inferColumns(table);
    sel = Math.min(sel, Math.max(0, columns.length - 1));
    const f = columns.find(c => !c.skip);
    if (!keyField || !columns.some(c => c.field.name === keyField)) keyField = f?.field.name ?? '';
  };
  reparse();

  const content = h('div', { class: 'ie' });
  let backBtn: HTMLButtonElement, nextBtn: HTMLButtonElement, finishBtn: HTMLButtonElement;
  const order = (): Page[] => (append ? ['format', 'where', 'name'] : ['format', 'where', 'fields', 'key', 'name']);
  const sync = () => {
    if (!backBtn) return;
    const i = order().indexOf(page);
    backBtn.disabled = i <= 0;
    nextBtn.disabled = i >= order().length - 1 || !table.names.length;
    finishBtn.disabled = !table.names.length;
  };

  // -- pages ------------------------------------------------------------------------------------------------------
  const pageFormat = (): HTMLElement => {
    const group = `d${Math.random()}`;
    const otherInput = textInput(other, v => { other = v.slice(0, 1); kind = 'other'; otherRadio.input.checked = true; refresh(); }, { testid: 'ie-other' });
    otherInput.classList.add('narrow');
    otherInput.maxLength = 1;
    const otherRadio = radio(group, 'Other:', kind === 'other', () => { kind = 'other'; refresh(); });
    const q = createCombo({ items: QUALIFIERS, value: qualifier, onChange: v => { qualifier = v; refresh(); } });
    q.el.style.width = '70px';
    const first = checkbox('First Row Contains Field Names', firstRowNames, v => { firstRowNames = v; refresh(); });
    const previewHolder = h('div', { class: 'ie-grow', style: 'display:flex;flex-direction:column;min-height:0' });
    const refresh = () => {
      reparse();
      const width = table.names.length;
      const head = firstRowNames ? table.names : Array.from({ length: width }, (_, i) => `Field${i + 1}`);
      const shown = (firstRowNames ? table.data : table.data).slice(0, PREVIEW_ROWS);
      previewHolder.replaceChildren(previewGrid(head, shown, { boldHeader: firstRowNames }));
      sync();
    };
    refresh();
    return h('div', { class: 'ie', style: 'width:100%;height:100%' },
      h('div', { class: 'ie-text' }, 'Choose the delimiter that separates your fields, and check the preview below. You can also pick the text qualifier that surrounds text values.'),
      h('div', { class: 'ie-row' }, h('span', { class: 'ie-label' }, 'Delimiter:'),
        radio(group, 'Comma', kind === 'comma', () => { kind = 'comma'; refresh(); }).el,
        radio(group, 'Tab', kind === 'tab', () => { kind = 'tab'; refresh(); }).el,
        radio(group, 'Semicolon', kind === 'semicolon', () => { kind = 'semicolon'; refresh(); }).el,
        radio(group, 'Space', kind === 'space', () => { kind = 'space'; refresh(); }).el,
        otherRadio.el, otherInput),
      h('div', { class: 'ie-row' }, first.el, h('span', { style: 'margin-left:12px' }, 'Text Qualifier:'), q.el),
      previewHolder);
  };

  const pageWhere = (): HTMLElement => {
    const group = `w${Math.random()}`;
    const combo = createCombo({ items: tableNames, value: existing, onChange: v => { existing = v; } });
    combo.el.classList.add('wide');
    const setAppend = (v: boolean) => { append = v; combo.el.toggleAttribute('data-off', !v); (combo.el.querySelector('input') as HTMLInputElement).disabled = !v; sync(); };
    const newR = radio(group, 'In a New Table', !append, () => setAppend(false));
    const oldR = radio(group, 'In an Existing Table', append, () => setAppend(true));
    if (!tableNames.length) oldR.input.disabled = true;
    const el = h('div', { class: 'ie', style: 'width:100%;height:100%' },
      h('div', { class: 'ie-text' }, 'You can store your data in a new table or in an existing table.'),
      h('div', { class: 'ie-text' }, 'Where would you like to store your data?'),
      h('div', { class: 'ie-sub' }, newR.el),
      h('div', { class: 'ie-sub' }, oldR.el, combo.el),
      h('div', { class: 'ie-text ie-note' }, append
        ? (firstRowNames ? 'Columns are matched to the fields of the table by name.' : 'Columns are matched to the fields of the table by position.')
        : ''));
    setAppend(append);
    return el;
  };

  const pageFields = (): HTMLElement => {
    const col = columns[sel];
    const holder = h('div', { class: 'ie-row' });
    if (col) {
      const nameIn = textInput(col.field.name, v => { col.field.name = fieldNameFrom(v, sel); }, { width: '120px', testid: 'ie-field-name', maxLength: 64 });
      nameIn.addEventListener('change', () => { col.field.name = fieldNameFrom(nameIn.value, sel); show('fields'); });
      const type = createCombo({ items: TYPE_CHOICES.map(c => c.label), value: typeLabel(col.field), onChange: v => { columns[sel] = withType(col, v, table); show('fields'); } });
      type.el.style.width = '110px';
      const idx = createCombo({ items: INDEXED, value: INDEXED[col.indexed === 'no' ? 0 : col.indexed === 'duplicates' ? 1 : 2], onChange: v => { col.indexed = v === INDEXED[0] ? 'no' : v === INDEXED[1] ? 'duplicates' : 'unique'; } });
      idx.el.style.width = '130px';
      const skip = checkbox('Do not import field (Skip)', col.skip, v => { col.skip = v; });
      holder.append(h('span', {}, 'Field Name:'), nameIn, h('span', {}, 'Data Type:'), type.el, h('span', {}, 'Indexed:'), idx.el, skip.el);
    }
    return h('div', { class: 'ie', style: 'width:100%;height:100%' },
      h('div', { class: 'ie-text' }, 'You can specify information about each of the fields you are importing. Click a column in the area below, then change its name, data type or index.'),
      holder,
      previewGrid(columns.map(c => (c.skip ? `(${c.field.name})` : c.field.name)), table.data.slice(0, PREVIEW_ROWS), { selected: sel, onSelect: i => { sel = i; show('fields'); } }));
  };

  const pageKey = (): HTMLElement => {
    const group = `k${Math.random()}`;
    const fieldNames = columns.filter(c => !c.skip).map(c => c.field.name);
    if (key.kind === 'field' && !fieldNames.includes(key.name)) key = { kind: 'auto' };
    const combo = createCombo({ items: fieldNames, value: keyField && fieldNames.includes(keyField) ? keyField : fieldNames[0] ?? '', onChange: v => { keyField = v; if (key.kind === 'field') key = { kind: 'field', name: v }; } });
    combo.el.classList.add('wide');
    keyField = combo.getValue();
    const own = radio(group, 'Choose my own primary key.', key.kind === 'field', () => { key = { kind: 'field', name: combo.getValue() }; });
    return h('div', { class: 'ie', style: 'width:100%;height:100%' },
      h('div', { class: 'ie-text' }, 'A primary key uniquely identifies each record in your table. It makes retrieving data quicker.'),
      h('div', { class: 'ie-text' }, 'Do you want VibeDB to add a primary key?'),
      h('div', { class: 'ie-sub' }, radio(group, 'Let VibeDB add primary key.', key.kind === 'auto', () => { key = { kind: 'auto' }; }).el),
      h('div', { class: 'ie-sub' }, own.el, combo.el),
      h('div', { class: 'ie-sub' }, radio(group, 'No primary key.', key.kind === 'none', () => { key = { kind: 'none' }; }).el));
  };

  const pageName = (): HTMLElement => {
    const nameIn = textInput(append ? existing : name, v => { name = v; }, { width: '300px', testid: 'ie-table-name', maxLength: 64 });
    nameIn.disabled = append;
    return h('div', { class: 'ie', style: 'width:100%;height:100%' },
      h('div', { class: 'ie-text' }, "That's all the information the wizard needs to import your data."),
      h('div', { class: 'ie-text' }, append ? 'Import to Table:' : 'Import to Table (the name of the new table):'),
      nameIn,
      h('div', { class: 'ie-text ie-note' }, 'Rows that cannot be converted are not imported. They are listed, with the reason, in a table named <Table>_ImportErrors.'));
  };

  const builders: Record<Page, () => HTMLElement> = { format: pageFormat, where: pageWhere, fields: pageFields, key: pageKey, name: pageName };
  const show = (p: Page) => {
    page = p;
    content.replaceChildren(builders[p]());
    sync();
  };
  const step = async (dir: 1 | -1) => {
    const ord = order();
    const next = ord[ord.indexOf(page) + dir];
    if (!next) return;
    if (dir === 1 && page === 'fields') {
      const names = columns.filter(c => !c.skip).map(c => lc(c.field.name));
      const dup = names.find((n, i) => names.indexOf(n) !== i);
      if (dup) { await messageBox98(o.doc, { prompt: `The field name '${dup}' is used more than once. Rename one of the fields or skip it.`, title: TITLE, buttons: 48 }); return; }
    }
    show(next);
  };

  const buildPlan = async (): Promise<ImportPlan | string> => {
    if (append) {
      const def = await o.schema.get(existing);
      if (!def) return `The table '${existing}' does not exist.`;
      const { columns: cols } = planAppend(def, table, firstRowNames);
      if (!cols.length) return firstRowNames
        ? `None of the field names in the first row match a field of '${existing}'. Go back and change the file, or import into a new table.`
        : `'${existing}' has no fields to import into.`;
      return { table: def.name, append: true, columns: cols, key: { kind: 'none' }, data: table.data, firstRow: table.firstRow };
    }
    const taken = await o.schema.nameTaken(name.trim());
    const plan: ImportPlan = { table: name.trim(), append: false, columns, key, data: table.data, firstRow: table.firstRow };
    const problems = planProblems(plan);
    if (taken) problems.push(`An object named '${name.trim()}' already exists. Choose another name.`);
    return problems.length ? problems.join('\n') : plan;
  };

  show('format');
  for (;;) {
    const shown = showDialog98(o.doc, {
      title: TITLE, placeKey: 'ie-text-wizard',
      content,
      buttons: [
        { label: 'Cancel', value: 'cancel', cancel: true },
        { label: '< Back', value: 'back', action: () => void step(-1) },
        { label: 'Next >', value: 'next', default: true, action: () => void step(1) },
        { label: 'Finish', value: 'finish' },
      ],
    });
    [, backBtn, nextBtn, finishBtn] = topDialogButtons(o.doc);
    sync();
    const v = await shown;
    if (v !== 'finish') return null;
    const plan = await buildPlan();
    if (typeof plan !== 'string') return plan;
    await messageBox98(o.doc, { prompt: plan, title: TITLE, buttons: 48 });
    show(append ? 'name' : 'name');
  }
}
