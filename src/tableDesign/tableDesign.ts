// The Table Design view: a window with the field grid on top, the property sheet below and a toolbar. The editing rules
// are in designModel.ts and fieldProps.ts, the save questions in saveFlow.ts; this file is the window around them.

import { createCombo, type Combo } from '@vb/ui98/combo';
import { h } from '@vb/ui98/dom';
import { inputBox98, messageBox98, vbCancel, vbNo, vbYes } from '@vb/ui98/dialogs';
import { createMdiWindow, type MdiWindow } from '@vb/ui98/mdiWindow';
import { parseDbError } from '../backend/vdbApi';
import { ICONS, iconUrl } from '../shell/icons';
import type { SchemaStore } from '../schema/schemaStore';
import { DATA_TYPES, DATA_TYPE_LABEL, type DataType } from '../schema/types';
import type { VdbFile } from '../db/vdbFile';
import { DesignModel } from './designModel';
import { indexesDialog, tablePropertiesDialog } from './designDialogs';
import { DESIGN_ICONS } from './designIcons';
import { PropertySheet } from './propertySheet';
import { freshTableName, runSave, type SavePrompts } from './saveFlow';
import './tableDesign.css';

export interface TableDesignOptions {
  mdiHost: HTMLElement;
  schema: SchemaStore;
  vdb: VdbFile;
  /** null = a new table. */
  table: string | null;
  /** Cascade position. */
  offset: number;
  /** After create/alter (the Database Window refreshes). */
  onSaved(name: string, fieldRenames: Array<[string, string]>): void;
  /** The "Datasheet View" button (after saving). */
  openDatasheet(name: string): void;
  onError(e: unknown): void;
}

export interface TableDesign {
  win: MdiWindow;
  readonly dirty: boolean;
  save(): Promise<boolean>;
}

const TITLE = 'VibeDB';
/** The grid always shows at least this many rows, the unused ones empty and ready for new fields. */
const MIN_ROWS = 14;
const CASCADE = 24;

type Col = 'sel' | 'name' | 'type' | 'desc';

const HINTS: Record<Exclude<Col, 'sel'>, string> = {
  name: 'A field name can be up to 64 characters long, including spaces.',
  type: 'The kind of data the field holds. Choose a data type from the list.',
  desc: 'Enter an optional description of the field. It is shown in the status bar when the field is selected in a form.',
};
const DEFAULT_HINT = 'Select a row, or click in a cell, to edit a field. The properties of the field appear below.';

interface GridRow { tr: HTMLTableRowElement; sel: HTMLElement; name: HTMLInputElement; type: Combo; desc: HTMLInputElement }

const msg = (doc: Document, prompt: string, buttons: number) => messageBox98(doc, { prompt, title: TITLE, buttons });

export async function openTableDesign(o: TableDesignOptions): Promise<TableDesign> {
  const def = o.table === null ? null : await o.schema.get(o.table);
  if (o.table !== null && !def) throw new Error(`3011|The table '${o.table}' does not exist.`);
  const title = def ? def.name : await freshTableName(o.schema);
  const tables = await o.schema.tableNames();
  return new TableDesignWindow(o, new DesignModel(def), title, tables);
}

class TableDesignWindow implements TableDesign {
  readonly win: MdiWindow;
  private readonly doc: Document;
  private readonly rows: GridRow[] = [];
  private readonly body = h('tbody');
  private readonly hint = h('div', { class: 'td-hint' }, DEFAULT_HINT);
  private readonly sheet: PropertySheet;
  private selected = new Set<number>();
  private anchor = 0;
  private current = 0;
  private closing = false;
  private saving = false;
  private dropAt = -1;

  constructor(private readonly o: TableDesignOptions, private readonly model: DesignModel, title: string, tables: string[]) {
    this.doc = o.mdiHost.ownerDocument;
    const at = 12 + (o.offset % 8) * CASCADE;
    this.win = createMdiWindow(o.mdiHost, {
      title: `${title} : Table`, icon: iconUrl(ICONS.design), x: at, y: at, width: 660, height: 480, resizable: true,
    });
    this.sheet = new PropertySheet({
      model, tables, setHint: t => { this.hint.textContent = t; },
      onEdit: () => this.afterEdit(), refuse: m => msg(this.doc, m, 48).then(() => undefined),
    });

    const grid = h('table', { class: 'td-grid' },
      h('thead', {}, h('tr', {}, h('th', { class: 'td-sel' }), h('th', {}, 'Field Name'), h('th', {}, 'Data Type'), h('th', {}, 'Description'))),
      this.body);
    const lower = h('div', { class: 'td-lower' }, h('div', { class: 'td-sheet' }, this.sheet.el), this.hint);
    this.win.body.classList.add('td');
    this.win.body.append(this.toolbar(), h('div', { class: 'td-upper' }, grid), lower);
    this.win.onClose = () => this.onClose();
    this.win.el.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        this.fire(this.save());
      }
    });
    this.syncRows();
    this.sheet.show(model.fields.length ? 0 : -1);
  }

  get dirty(): boolean { return this.model.dirty; }

  private fire(p: Promise<unknown>): void { p.catch(e => this.o.onError(e)); }

  // -- toolbar --------------------------------------------------------------------------------------------------------

  private toolbar(): HTMLElement {
    const btn = (icon: string, title: string, run: () => void | Promise<void>) => {
      const b = h('button', { class: 'dbw-tool', title, 'aria-label': title, type: 'button' }) as HTMLButtonElement;
      b.innerHTML = icon;
      b.addEventListener('click', () => this.fire(Promise.resolve(run())));
      return b;
    };
    const sep = () => h('span', { class: 'dbw-sep' });
    return h('div', { class: 'dbw-toolbar td-toolbar' },
      btn(ICONS.table, 'Datasheet View', () => this.datasheet()),
      btn(DESIGN_ICONS.save, 'Save', () => this.save().then(() => undefined)),
      sep(),
      btn(DESIGN_ICONS.key, 'Primary Key', () => this.primaryKey()),
      btn(DESIGN_ICONS.indexes, 'Indexes', () => this.editIndexes()),
      sep(),
      btn(DESIGN_ICONS.insertRows, 'Insert Rows', () => this.insertRows()),
      btn(DESIGN_ICONS.deleteRows, 'Delete Rows', () => this.deleteRows()),
      sep(),
      btn(DESIGN_ICONS.properties, 'Properties', () => this.editTableProperties()));
  }

  // -- grid -----------------------------------------------------------------------------------------------------------

  private makeRow(): GridRow {
    const sel = h('td', { class: 'td-sel', tabindex: '0' });
    const name = h('input', { type: 'text', class: 'td-in', maxlength: '64', dataset: { col: 'name' } });
    const type = createCombo({ items: DATA_TYPES.map(t => DATA_TYPE_LABEL[t]), onChange: v => this.editType(row, v) });
    type.el.querySelector('input')!.dataset.col = 'type';
    const desc = h('input', { type: 'text', class: 'td-in', dataset: { col: 'desc' } });
    const tr = h('tr', {}, sel, h('td', {}, name), h('td', { class: 'td-type' }, type.el), h('td', {}, desc));
    const row: GridRow = { tr, sel, name, type, desc };
    name.addEventListener('change', () => this.editName(row, name.value));
    desc.addEventListener('change', () => this.editDescription(row, desc.value));
    tr.addEventListener('focusin', e => this.onFocusIn(row, e.target as HTMLElement));
    sel.addEventListener('mousedown', e => this.onSelectorDown(row, e));
    sel.addEventListener('keydown', e => this.onSelectorKey(row, e));
    for (const input of [name, desc]) input.addEventListener('keydown', e => this.onCellKey(row, input, e));
    return row;
  }

  private indexOf(row: GridRow): number { return this.rows.indexOf(row); }
  private get count(): number { return this.model.fields.length; }

  /** Makes the grid show the model: rows for every field plus empty ones, values, glyphs and selection. */
  private syncRows(): void {
    const want = Math.max(MIN_ROWS, this.count + 1);
    while (this.rows.length < want) { const r = this.makeRow(); this.rows.push(r); this.body.append(r.tr); }
    while (this.rows.length > want) this.rows.pop()!.tr.remove();
    const key = this.model.keyPositions();
    if (this.current > this.count) this.current = this.count;
    this.rows.forEach((row, i) => {
      const f = this.model.fields[i];
      const set = (input: HTMLInputElement, v: string) => { if (input.value !== v) input.value = v; };
      set(row.name, f?.name ?? '');
      set(row.desc, f?.description ?? '');
      row.type.setValue(f ? DATA_TYPE_LABEL[f.type] : '');
      row.sel.innerHTML = `${i === this.current ? '<span class="td-arrow"></span>' : ''}${key.has(i) ? DESIGN_ICONS.rowKey : ''}`;
      row.tr.classList.toggle('td-selected', this.selected.has(i));
      row.tr.classList.toggle('td-future', i > this.count);
      row.tr.classList.toggle('td-drop', i === this.dropAt);
    });
  }

  /** After the model changed: grid, property sheet and (for a rename) nothing else to fix. */
  private afterEdit(): void {
    this.syncRows();
    this.sheet.refresh();
  }

  private colOf(target: HTMLElement): Col {
    if (target.classList.contains('td-sel')) return 'sel';
    return (target.dataset.col as Col | undefined) ?? 'name';
  }

  private focusCell(i: number, col: Col): void {
    const row = this.rows[i];
    const el = col === 'sel' ? row.sel : col === 'type' ? row.type.el.querySelector('input') : col === 'desc' ? row.desc : row.name;
    el?.focus();
  }

  private onFocusIn(row: GridRow, target: HTMLElement): void {
    const i = this.indexOf(row);
    const col = this.colOf(target);
    if (i > this.count) this.model.padTo(i - 1);   // empty rows between fields are allowed (and ignored on save)
    if (!this.selected.has(i)) this.selected.clear();
    this.hint.textContent = col === 'sel' ? DEFAULT_HINT : HINTS[col];
    if (i !== this.current) {
      this.current = i;
      this.sheet.show(i < this.count ? i : -1);
    }
    this.syncRows();
  }

  private editName(row: GridRow, text: string): void {
    const i = this.indexOf(row);
    if (i >= this.count) {
      if (text === '') return;
      this.model.addField(text);
    } else {
      this.model.setName(i, text);
    }
    this.afterEdit();
  }

  private editType(row: GridRow, label: string): void {
    const type = DATA_TYPES.find(t => DATA_TYPE_LABEL[t] === label) as DataType;
    const i = this.indexOf(row);
    if (i >= this.count) this.model.addField('', type);
    else this.model.setType(i, type);
    this.sheet.show(i);
    this.afterEdit();
  }

  private editDescription(row: GridRow, text: string): void {
    const i = this.indexOf(row);
    if (i >= this.count) {
      if (text === '') return;
      this.model.addField('');
    }
    this.model.patch(i >= this.count ? this.count - 1 : i, { description: text || undefined });
    this.afterEdit();
  }

  /** Up and down in a text cell move to the same cell of the next row; Enter goes on to the Data Type. */
  private onCellKey(row: GridRow, input: HTMLInputElement, e: KeyboardEvent): void {
    const i = this.indexOf(row);
    const col = this.colOf(input);
    if (e.key === 'ArrowDown' && i < this.count) this.focusCell(i + 1, col);
    else if (e.key === 'ArrowUp' && i > 0) this.focusCell(i - 1, col);
    else if (e.key === 'Enter' && col === 'name') {
      input.dispatchEvent(new Event('change'));
      this.focusCell(i, 'type');
    } else return;
    e.preventDefault();
  }

  // -- row selection and moving --------------------------------------------------------------------------------------

  private onSelectorDown(row: GridRow, e: MouseEvent): void {
    const i = this.indexOf(row);
    if (e.button !== 0 || i >= this.count) return;
    e.preventDefault();
    row.sel.focus();
    const wasSelected = this.selected.has(i);
    const plain = !e.shiftKey && !e.ctrlKey && !e.metaKey;
    if (e.shiftKey) this.selectRange(this.anchor, i);
    else if (!plain) { if (wasSelected) this.selected.delete(i); else this.selected.add(i); this.anchor = i; }
    else if (!wasSelected) { this.selected = new Set([i]); this.anchor = i; }
    this.syncRows();
    this.trackDrag(i, plain && wasSelected);
  }

  private selectRange(a: number, b: number): void {
    this.selected = new Set();
    for (let k = Math.min(a, b); k <= Math.max(a, b); k++) this.selected.add(k);
  }

  /** Follows the mouse after a press on a row selector: dragging over rows extends the selection (or, when `move`, drops the selected rows). */
  private trackDrag(from: number, move: boolean): void {
    let hover = from;
    const over = (e: Event) => {
      const tr = (e.target as HTMLElement).closest('tr');
      const k = this.rows.findIndex(r => r.tr === tr);
      if (k < 0) return;
      hover = Math.min(k, this.count);
      if (move) this.dropAt = hover; else this.selectRange(this.anchor, Math.min(hover, this.count - 1));
      this.syncRows();
    };
    const up = () => {
      this.doc.removeEventListener('mouseover', over, true);
      this.doc.removeEventListener('mouseup', up, true);
      this.win.body.classList.remove('td-dragging');
      this.dropAt = -1;
      if (move && hover === from) this.selected = new Set([from]);   // a click on a selected row selects just it
      if (move && hover !== from) {
        this.selected = new Set(this.model.moveFields([...this.selected], hover));
        this.current = [...this.selected][0] ?? this.current;
        this.sheet.show(this.current);
      }
      this.syncRows();
    };
    this.doc.addEventListener('mouseover', over, true);
    this.doc.addEventListener('mouseup', up, true);
    if (move) this.win.body.classList.add('td-dragging');
  }

  private onSelectorKey(row: GridRow, e: KeyboardEvent): void {
    const i = this.indexOf(row);
    switch (e.key) {
      case 'Delete': this.fire(this.deleteRows()); break;
      case 'Insert': this.insertRows(); break;
      case 'ArrowDown': case 'ArrowUp': {
        const to = Math.max(0, Math.min(this.count - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
        this.selected = new Set([to]);
        this.anchor = to;
        this.focusCell(to, 'sel');
        break;
      }
      case 'Enter': this.focusCell(i, 'name'); break;
      default: return;
    }
    e.preventDefault();
  }

  /** The rows the toolbar acts on: the selected ones, else the current row (only real fields). */
  private targets(): number[] {
    const list = this.selected.size ? [...this.selected] : [this.current];
    return list.filter(i => i < this.count).sort((a, b) => a - b);
  }

  // -- toolbar actions ------------------------------------------------------------------------------------------------

  private insertRows(): void {
    const t = this.targets();
    if (!t.length) return;
    this.model.insertRows(t[0], t.length);
    this.selected = new Set(t.map((_, k) => t[0] + k));
    this.current = t[0];
    this.afterEdit();
    this.sheet.show(this.current);
  }

  private async deleteRows(): Promise<void> {
    const t = this.targets();
    if (!t.length) return;
    // a field that is not in the table yet has no data to lose
    if (t.some(i => this.model.fields[i].sourceName)) {
      const a = await msg(this.doc, 'Do you want to permanently delete the selected field(s) and all the data in the field(s)?', 4 + 32);
      if (a !== vbYes) return;
    }
    this.model.deleteFields(t);
    this.selected.clear();
    this.current = Math.min(t[0], Math.max(0, this.count - 1));
    this.afterEdit();
    this.sheet.show(this.count ? this.current : -1);
  }

  private async primaryKey(): Promise<void> {
    const t = this.targets();
    if (!t.length) return;
    if (this.model.keyBlocked(t)) {
      await msg(this.doc, 'Memo, Hyperlink and OLE Object fields cannot be part of the primary key.', 48);
      return;
    }
    this.model.togglePrimaryKey(t);
    this.afterEdit();
  }

  private async editIndexes(): Promise<void> {
    const result = await indexesDialog(this.doc, {
      fieldNames: this.model.fields.map(f => f.name).filter(Boolean),
      indexes: this.model.indexes,
      validate: ix => this.model.indexProblems(ix),
    });
    if (!result) return;
    this.model.setIndexes(result);
    this.afterEdit();
  }

  private async editTableProperties(): Promise<void> {
    const m = this.model;
    const r = await tablePropertiesDialog(this.doc, {
      description: m.description ?? '', validationRule: m.validationRule ?? '', validationText: m.validationText ?? '',
    });
    if (!r) return;
    m.description = r.description || undefined;
    m.validationRule = r.validationRule || undefined;
    m.validationText = r.validationText || undefined;
  }

  private async datasheet(): Promise<void> {
    if (this.model.isNew || this.model.dirty) {
      const a = await msg(this.doc, 'You must save the table first. Do you want to save it now?', 4 + 32);
      if (a !== vbYes || !(await this.save())) return;
    }
    this.o.openDatasheet(this.model.name);
  }

  // -- saving and closing ---------------------------------------------------------------------------------------------

  private prompts(): SavePrompts {
    const doc = this.doc;
    return {
      askName: async suggestion => (await inputBox98(doc, { prompt: 'Enter a name for the new table:', title: 'Save As', defaultText: suggestion })).trim() || null,
      askCreateKey: async () => {
        const a = await msg(doc, 'There is no primary key defined.\n\nAlthough a primary key is not required, it is highly recommended: a table without one cannot be related to others in the best way.\n\nDo you want to create a primary key now?', 3 + 32);
        return a === vbYes ? true : a === vbNo ? false : null;
      },
      confirmLoss: async warnings => (await msg(doc, `Some data may be lost.\n\n${warnings.join('\n')}\n\nDo you want to continue anyway?`, 4 + 48)) === vbYes,
      showProblems: async m => { await msg(doc, m.join('\n'), 48); },
      showError: async e => { await msg(doc, parseDbError(e).message, 16); },
    };
  }

  async save(): Promise<boolean> {
    if (this.saving) return false;
    this.saving = true;
    try {
      const renames = this.model.isNew ? [] : this.model.fieldRenames();
      const result = await runSave(this.model, this.o.schema, this.prompts());
      if (result !== 'saved') return false;
      this.win.setTitle(`${this.model.name} : Table`);
      this.afterEdit();
      this.o.onSaved(this.model.name, renames);
      return true;
    } finally {
      this.saving = false;
    }
  }

  /** Closing with changes asks first; the window closes once the answer is in. */
  private onClose(): boolean {
    if (this.closing || !this.model.dirty) return true;
    this.fire(this.askSaveThenClose());
    return false;
  }

  private async askSaveThenClose(): Promise<void> {
    const name = this.model.name || 'Table1';
    const a = await msg(this.doc, `Do you want to save changes to the design of table '${name}'?`, 3 + 32);
    if (a === vbCancel) return;
    if (a === vbYes && !(await this.save())) return;
    this.closing = true;
    this.win.close();
  }
}
