// The datasheet grid: a virtualised table (only the rows in view exist in the DOM), a record selector column, and one
// editor that sits over the current cell and keeps the keyboard focus. In "select" mode the editor's text is all
// selected and the arrow keys move between cells, so typing replaces the value; in "edit" mode (after typing, a click or
// F2) the arrow keys move the caret. Changes collect in a record buffer that is saved when the record is left.

import { h } from '@vb/ui98/dom';
import { messageBox98, vbYes } from '@vb/ui98/dialogs';
import type { DbValue } from '../backend/vdbApi';
import { defaultFor, editText, validateField, validateRecord } from '../schema/fieldValues';
import { deleteBack, deleteForward, emptyDisplay, fillFromText, firstSlot, fromStored, insertChar, parseMask, toStored, validateDisplay, type InputMask } from '../schema/inputMask';
import type { DatasheetLayout, FieldDef } from '../schema/types';
import { SELECTOR } from '../shell/icons';
import type { DatasheetData } from './datasheetData';
import { openLookupDropdown, type LookupDropdown } from './lookupDropdown';

export const ROW_H = 18;
const SEL_W = 20;
/** The rows read around the visible ones, so short scrolls need no query. */
const LOAD_BLOCK = 100;
const MIN_COL_W = 24;
const vbExclamation = 48, vbYesNo = 4, vbQuestion = 32;

const NUMERIC = new Set(['number', 'currency', 'autonumber', 'datetime']);

function defaultWidth(f: FieldDef): number {
  const byType: Record<string, number> = {
    text: Math.max(60, Math.min(160, (f.size ?? 50) * 3)), memo: 160, hyperlink: 140, number: 70, currency: 80,
    datetime: 90, autonumber: 70, yesno: 50, ole: 110,
  };
  return Math.max(byType[f.type] ?? 90, (f.caption || f.name).length * 7 + 16);
}

export interface GridHost {
  /** Something the toolbar or navigation bar shows changed (current record, count, dirty state ...). */
  changed(): void;
  error(e: unknown): void;
  contextMenu(e: MouseEvent, where: 'cell' | 'header'): void;
  /** Column widths, hidden or frozen columns changed: the layout to save. */
  layoutChanged(layout: DatasheetLayout): void;
}

export class DatasheetGrid {
  readonly el: HTMLElement;
  /** The current cell; `row` may be the record being added or the new-record row. */
  cur = { row: 0, col: 0 };
  /** The selected records (by row, inclusive), chosen with the record selectors. */
  selection: { from: number; to: number } | null = null;
  private mode: 'select' | 'edit' = 'select';
  /** The record with unsaved changes, and the changes by field name. */
  private bufferRow: number | null = null;
  private buffer: Record<string, DbValue> = {};
  /** The Default Values of the record being added (fixed when the new-record row is first entered). */
  private newValues: DbValue[] | null = null;
  private fieldStart = '';
  private widths: number[] = [];
  /** Names of hidden and frozen fields (lower case). */
  private hiddenNames = new Set<string>();
  private frozenNames: string[] = [];
  /** The selected columns (field indexes, inclusive range in visible order), chosen with the column headers. */
  colSelection: { from: number; to: number } | null = null;
  private colAnchor = 0;
  private readonly head: HTMLElement;
  private readonly body: HTMLElement;
  private readonly editor: HTMLTextAreaElement;
  private readonly dropButton: HTMLElement;
  private dropdown: LookupDropdown | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private loading = false;
  private warned = false;

  constructor(private readonly doc: Document, private readonly data: DatasheetData, private readonly host: GridHost) {
    this.head = h('div', { class: 'ds-head' });
    this.editor = h('textarea', { class: 'ds-editor', rows: 1, wrap: 'off' });
    this.dropButton = h('span', { class: 'ds-drop cb98-arrow', role: 'button', 'aria-label': 'Open list' }, h('span', { class: 'cb98-glyph' }));
    this.body = h('div', { class: 'ds-body' }, this.editor, this.dropButton);
    this.el = h('div', { class: 'ds-scroll', tabindex: '-1' }, this.head, this.body);
    this.resetWidths();
    this.el.addEventListener('scroll', () => this.render());
    this.el.addEventListener('mousedown', e => this.onMouseDown(e));
    this.el.addEventListener('contextmenu', e => this.onContextMenu(e));
    this.editor.addEventListener('keydown', e => this.onKey(e));
    this.editor.addEventListener('input', e => { this.onInput(); this.autoComplete(e); });
    this.editor.addEventListener('focus', () => void this.refreshLookup());
    this.editor.addEventListener('paste', e => this.onPaste(e));
    this.dropButton.addEventListener('mousedown', e => { e.preventDefault(); e.stopPropagation(); this.toggleDropdown(); });
  }

  // -- state -----------------------------------------------------------------------------------------------------------

  /** True while the record being added has changes (it then has a row, and the new-record row moves below it). */
  private get adding(): boolean { return this.bufferRow !== null && this.bufferRow >= this.data.count; }
  /** The index of the new-record row, or -1 for a read-only table. */
  get newRow(): number { return this.data.readOnly ? -1 : this.data.count + (this.adding ? 1 : 0); }
  /** All rows, the new-record row included. */
  get rowCount(): number { return this.data.count + (this.adding ? 1 : 0) + (this.data.readOnly ? 0 : 1); }
  get dirty(): boolean { return this.bufferRow !== null; }
  get fields(): FieldDef[] { return this.data.fields; }

  private resetWidths(): void {
    const old = new Map(this.fields.map((f, i) => [f.name, this.widths[i]]));
    const saved = new Map(Object.entries(this.data.def.datasheet?.widths ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    this.widths = this.fields.map(f => old.get(f.name) ?? saved.get(f.name.toLowerCase()) ?? defaultWidth(f));
  }

  /** Reads hidden and frozen columns from the table's saved layout. */
  loadLayout(): void {
    const l = this.data.def.datasheet;
    this.hiddenNames = new Set((l?.hidden ?? []).map(n => n.toLowerCase()));
    this.frozenNames = (l?.frozen ?? []).map(n => n.toLowerCase());
    this.colSelection = null;
  }

  /** The visible fields (indexes): frozen ones first, then the others in design order. */
  visible(): number[] {
    const idx = (n: string) => this.fields.findIndex(f => f.name.toLowerCase() === n);
    const frozen = this.frozenNames.map(idx).filter(i => i >= 0 && !this.hiddenNames.has(this.fields[i].name.toLowerCase()));
    const rest = this.fields.map((f, i) => i).filter(i => !frozen.includes(i) && !this.hiddenNames.has(this.fields[i].name.toLowerCase()));
    return [...frozen, ...rest];
  }
  isFrozen(col: number): boolean { return this.frozenNames.includes(this.fields[col]?.name.toLowerCase()); }
  isHidden(col: number): boolean { return this.hiddenNames.has(this.fields[col]?.name.toLowerCase()); }
  /** Total width of the frozen columns (including the record selectors). */
  private get frozenWidth(): number {
    return this.visible().filter(c => this.isFrozen(c)).reduce((a, c) => a + this.widths[c], SEL_W);
  }

  currentLayout(): DatasheetLayout {
    const widths: Record<string, number> = {};
    this.fields.forEach((f, i) => { widths[f.name] = this.widths[i]; });
    return {
      widths,
      hidden: this.fields.filter(f => this.hiddenNames.has(f.name.toLowerCase())).map(f => f.name),
      frozen: this.visible().filter(c => this.isFrozen(c)).map(c => this.fields[c].name),
    };
  }

  private layoutChanged(): void {
    const layout = this.currentLayout();
    this.data.def.datasheet = layout;
    this.host.layoutChanged(layout);
    this.render();
    this.host.changed();
  }

  /** Hides (or shows) fields by name; the current cell moves to a visible column. */
  setHidden(names: string[]): void {
    this.hiddenNames = new Set(names.map(n => n.toLowerCase()));
    this.frozenNames = this.frozenNames.filter(n => !this.hiddenNames.has(n));
    this.ensureVisibleCol();
    this.colSelection = null;
    this.layoutChanged();
  }

  /** Freezes the selected columns (or the current one): they move to the left and stay put when scrolling. */
  freezeSelected(): void {
    const cols = this.selectedCols();
    this.frozenNames = [...this.visible().filter(c => this.isFrozen(c) || cols.includes(c)).map(c => this.fields[c].name.toLowerCase())];
    this.el.scrollLeft = 0;
    this.layoutChanged();
  }

  unfreezeAll(): void {
    this.frozenNames = [];
    this.layoutChanged();
  }

  hideSelected(): void {
    const cols = this.selectedCols();
    const names = [...this.hiddenNames, ...cols.map(c => this.fields[c].name.toLowerCase())];
    // never hide every column
    if (names.length >= this.fields.length) return;
    this.setHidden(names);
  }

  /** The selected columns, or the current one. */
  selectedCols(): number[] {
    const vis = this.visible();
    if (!this.colSelection) return [this.cur.col];
    const a = vis.indexOf(this.colSelection.from), b = vis.indexOf(this.colSelection.to);
    return vis.slice(Math.min(a, b), Math.max(a, b) + 1);
  }

  private ensureVisibleCol(): void {
    const vis = this.visible();
    if (!vis.includes(this.cur.col) && vis.length) { this.cur.col = vis[0]; this.loadEditor(); }
  }

  /** Runs `fn` after everything queued before it; failures go to the host. */
  run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    this.pending++;
    const p = this.queue.then(fn).catch(e => { this.host.error(e); return undefined; }).finally(() => { this.pending--; });
    this.queue = p;
    return p;
  }
  /** Moves and saves still queued: keys typed meanwhile wait for them (see typeWhileBusy). */
  private pending = 0;

  /** The values of row `row` as shown (saved values with the buffer on top), or undefined while not read yet. */
  values(row: number): DbValue[] | undefined {
    // past the saved records: the record being added and the new-record row both show its Default Values
    const base = row < this.data.count ? this.data.row(row) : this.newRecordValues();
    if (!base || row !== this.bufferRow) return base;
    return this.fields.map((f, i) => (f.name in this.buffer ? this.buffer[f.name] : base[i]));
  }

  private newRecordValues(): DbValue[] {
    this.newValues ??= this.fields.map(f => defaultFor(f));
    return this.newValues;
  }

  /** Numbers and dates line up on the right; a lookup shows the list's text, so it does not. */
  private rightAligned(col: number): boolean {
    return NUMERIC.has(this.fields[col]?.type ?? '') && !this.data.lookup(col);
  }

  private readOnlyCol(col: number): boolean {
    const t = this.fields[col]?.type;
    return this.data.readOnly || t === 'autonumber' || t === 'ole';
  }

  // -- rendering -------------------------------------------------------------------------------------------------------

  private colLeft(col: number): number {
    let x = SEL_W;
    for (const c of this.visible()) { if (c === col) break; x += this.widths[c]; }
    return x;
  }

  private get totalWidth(): number { return this.visible().reduce((a, c) => a + this.widths[c], SEL_W); }

  /** Style that keeps a frozen column's cell at the left while the datasheet scrolls sideways. */
  private frozenStyle(col: number): Record<string, string> {
    if (!this.isFrozen(col)) return {};
    return { position: 'sticky', left: `${this.colLeft(col)}px`, zIndex: '1' };
  }

  private visibleRange(): [number, number] {
    const height = this.el.clientHeight || 400;   // no layout (tests): as if 400 pixels high
    const first = Math.max(0, Math.floor(this.el.scrollTop / ROW_H) - 2);
    return [first, Math.min(this.rowCount, first + Math.ceil(height / ROW_H) + 4)];
  }

  /** Rows that fit in view (PgUp / PgDn). */
  private get pageRows(): number { return Math.max(1, Math.floor(((this.el.clientHeight || 400) - ROW_H) / ROW_H)); }

  /** Draws the header and the rows in view, and reads rows that are not in memory yet. */
  render(): void {
    this.renderHead();
    this.body.style.height = `${this.rowCount * ROW_H}px`;
    this.body.style.width = `${this.totalWidth}px`;
    const [first, last] = this.visibleRange();
    for (const r of [...this.body.querySelectorAll('.ds-row')]) r.remove();
    let missing = false;
    const rows: HTMLElement[] = [];
    for (let r = first; r < last; r++) {
      const v = this.values(r);
      if (!v) missing = true;
      rows.push(this.renderRow(r, v));
    }
    this.body.prepend(...rows);
    this.placeEditor();
    if (missing && !this.loading) void this.loadAround(first, last);
  }

  private async loadAround(first: number, last: number): Promise<void> {
    this.loading = true;
    try {
      await this.data.load(Math.floor(first / LOAD_BLOCK) * LOAD_BLOCK, Math.ceil(last / LOAD_BLOCK) * LOAD_BLOCK);
    } catch (e) {
      this.host.error(e);
      return;
    } finally {
      this.loading = false;
    }
    this.render();
  }

  private renderHead(): void {
    const cells = this.visible().map(i => {
      const f = this.fields[i];
      const grip = h('span', { class: 'ds-resize' });
      grip.addEventListener('mousedown', e => this.startResize(e, i));
      return h('div', { class: `ds-hcell${i === this.cur.col ? ' current' : ''}${this.isColSelected(i) ? ' selected' : ''}${this.isFrozen(i) ? ' frozen' : ''}`, 'data-col': String(i),
        style: { width: `${this.widths[i]}px`, ...this.frozenStyle(i), ...(this.isFrozen(i) ? { zIndex: '2' } : {}) } },
        h('span', { class: 'ds-htext' }, f.caption || f.name), grip);
    });
    this.head.replaceChildren(h('div', { class: 'ds-corner' }), ...cells);
    this.head.style.width = `${this.totalWidth}px`;
  }

  private isColSelected(col: number): boolean {
    return !!this.colSelection && this.selectedCols().includes(col);
  }

  private selectorGlyph(r: number): string {
    if (r === this.cur.row) return r === this.bufferRow ? SELECTOR.editing : SELECTOR.current;
    return r === this.newRow ? SELECTOR.star : '';
  }

  private renderRow(r: number, v: DbValue[] | undefined): HTMLElement {
    const selected = this.selection && r >= this.selection.from && r <= this.selection.to;
    const sel = h('div', { class: 'ds-sel', 'data-row': String(r) });
    sel.innerHTML = this.selectorGlyph(r);
    const row = h('div', { class: `ds-row${selected ? ' selected' : ''}${r === this.newRow ? ' ds-new' : ''}`, style: { top: `${r * ROW_H}px` } }, sel);
    const colSel = this.colSelection ? new Set(this.selectedCols()) : null;
    this.visible().forEach(c => {
      const cell = h('div', {
        class: `ds-cell${this.rightAligned(c) ? ' ds-num' : ''}${r === this.cur.row && c === this.cur.col ? ' current' : ''}${colSel?.has(c) ? ' colsel' : ''}${this.isFrozen(c) ? ' frozen' : ''}`,
        'data-row': String(r), 'data-col': String(c), style: { width: `${this.widths[c]}px`, ...this.frozenStyle(c) },
      });
      if (v) this.fillCell(cell, r, c, v[c]);
      row.append(cell);
    });
    return row;
  }

  private fillCell(cell: HTMLElement, r: number, c: number, v: DbValue): void {
    const f = this.fields[c];
    if (f.type === 'yesno') {
      cell.classList.add('ds-check');
      cell.append(h('input', { type: 'checkbox', checked: v !== null && Number(v) !== 0, tabindex: '-1', disabled: this.data.readOnly }));
    } else if (f.type === 'autonumber' && v === null && r >= this.data.count) cell.textContent = '(AutoNumber)';
    else cell.textContent = this.data.cellText(c, v);
  }

  /** Puts the editor over the current cell (the yes/no checkbox shows through it). */
  private placeEditor(): void {
    const { row, col } = this.cur;
    const f = this.fields[col];
    const ed = this.editor;
    ed.style.top = `${row * ROW_H}px`;
    // a frozen column's editor follows the horizontal scroll
    const shift = this.isFrozen(col) ? this.el.scrollLeft : 0;
    ed.style.left = `${this.colLeft(col) + shift}px`;
    ed.style.display = this.isHidden(col) ? 'none' : '';
    ed.style.width = `${this.widths[col]}px`;
    ed.classList.toggle('ds-num', this.rightAligned(col));
    ed.classList.toggle('ds-hidden', !f || f.type === 'yesno');
    ed.classList.toggle('ds-password', this.isPassword(col));
    const lookup = f && !this.readOnlyCol(col) && this.data.lookup(col);
    this.dropButton.style.display = lookup ? '' : 'none';
    if (lookup) {
      this.dropButton.style.top = `${row * ROW_H}px`;
      this.dropButton.style.left = `${this.colLeft(col) + shift + this.widths[col] - 16}px`;
    }
  }

  /** The text the editor starts with in the current cell. */
  private startText(): string {
    const { row, col } = this.cur;
    const f = this.fields[col];
    const v = this.values(row)?.[col] ?? null;
    if (!f || f.type === 'yesno') return '';
    if (f.type === 'autonumber') return v === null ? (row >= this.data.count ? '(AutoNumber)' : '') : String(v);
    if (f.type === 'ole' || this.data.lookup(col)) return this.data.cellText(col, v);
    const mask = this.maskOf(col);
    if (mask) return fromStored(mask, typeof v === 'string' ? v : v === null ? null : String(v));
    return editText(f, v);
  }

  /** Fills the editor for the current cell, in select mode. */
  private loadEditor(): void {
    this.fieldStart = this.startText();
    this.editor.value = this.fieldStart;
    // a Yes/No cell changes with the space bar or a click only
    this.editor.readOnly = this.readOnlyCol(this.cur.col) || this.fields[this.cur.col]?.type === 'yesno';
    this.mode = 'select';
    this.editor.select();
  }

  focus(): void { this.editor.focus({ preventScroll: true }); }

  private scrollIntoView(): void {
    const { row, col } = this.cur;
    const top = row * ROW_H, el = this.el, headH = ROW_H;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (el.clientHeight && top + ROW_H + headH > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_H + headH - el.clientHeight;
    if (this.isFrozen(col)) return;
    const left = this.colLeft(col), right = left + this.widths[col];
    const fz = this.frozenWidth;
    if (left - fz < el.scrollLeft) el.scrollLeft = left - fz;
    else if (el.clientWidth && right > el.scrollLeft + el.clientWidth) el.scrollLeft = right - el.clientWidth;
  }

  // -- moving and saving -----------------------------------------------------------------------------------------------

  private async message(prompt: string): Promise<void> {
    await messageBox98(this.doc, { prompt, title: 'VibeDB', buttons: vbExclamation });
    this.focus();
  }

  /** Takes the editor's text into the record buffer; false (after saying why) when it is not a valid value. */
  async commitField(): Promise<boolean> {
    this.dropdown?.close();
    const text = this.editor.value;
    if (text === this.fieldStart || this.readOnlyCol(this.cur.col)) return true;
    const f = this.fields[this.cur.col];
    const mask = this.maskOf(this.cur.col);
    if (mask) {
      const bad = validateDisplay(mask, text, f.inputMask!);
      if (bad) { await this.message(bad); return false; }
    }
    const r = mask ? this.data.parseCell(this.cur.col, toStored(mask, text) ?? '') : this.data.parseCell(this.cur.col, text);
    if (!r.ok) { await this.message(r.error); return false; }
    // Required is checked when the record is saved, so a field can be left empty for a moment
    const problem = r.value === null ? null : validateField(f, r.value);
    if (problem) { await this.message(problem); return false; }
    this.setValue(this.cur.col, r.value);
    this.fieldStart = text;
    return true;
  }

  private setValue(col: number, v: DbValue): void {
    if (this.bufferRow !== this.cur.row) { this.bufferRow = this.cur.row; this.buffer = {}; }
    this.buffer[this.fields[col].name] = v;
  }

  /** Saves the record buffer; false (after saying why) when it could not be saved. */
  async saveRecord(): Promise<boolean> {
    // one save at a time: a second call (a double click on Save ...) waits for the first and finds nothing left to save
    while (this.saving) await this.saving;
    const p = this.saveRecordNow();
    this.saving = p.then(() => undefined, () => undefined).finally(() => { this.saving = null; });
    return p;
  }
  private saving: Promise<unknown> | null = null;

  private async saveRecordNow(): Promise<boolean> {
    const row = this.bufferRow;
    if (row === null) return true;
    const names = Object.keys(this.buffer);
    if (!names.length) { this.discardRecord(); return true; }
    const values = this.values(row)!;
    const adding = row >= this.data.count;
    for (const [i, f] of this.fields.entries()) {
      if (this.readOnlyCol(i) || (!adding && !(f.name in this.buffer))) continue;
      const problem = validateField(f, values[i]);
      if (problem) { await this.message(problem); return false; }
    }
    const record = Object.fromEntries(this.fields.map((f, i) => [f.name, values[i]]));
    const problem = validateRecord(this.data.def, record);
    if (problem) { await this.message(problem); return false; }
    try {
      if (adding) {
        await this.data.insert(Object.fromEntries(this.fields.filter((_, i) => !this.readOnlyCol(i)).map(f => [f.name, record[f.name]])));
        this.newValues = null;
      } else await this.data.update(row, this.buffer);
    } catch (e) {
      await this.message(this.data.errorText(e));
      return false;
    }
    this.bufferRow = null;
    this.buffer = {};
    this.host.changed();
    return true;
  }

  private discardRecord(): void {
    if (this.adding) this.newValues = null;
    this.bufferRow = null;
    this.buffer = {};
  }

  /** Leaves the current record: its field and then the record are saved. */
  async leaveRecord(): Promise<boolean> {
    return await this.commitField() && await this.saveRecord();
  }

  /** Makes (row, col) the current cell, saving the field and, when the record changes, the record first. */
  async go(row: number, col: number, o: { edit?: boolean; keepSelection?: boolean } = {}): Promise<boolean> {
    row = Math.max(0, Math.min(this.rowCount - 1, row));
    col = Math.max(0, Math.min(this.fields.length - 1, col));
    if (!o.keepSelection) { this.selection = null; this.colSelection = null; }
    if (this.isHidden(col) && this.visible().length) col = this.visible()[0];
    if (row !== this.cur.row || col !== this.cur.col) {
      if (!await this.commitField()) return false;
      if (row !== this.cur.row && !await this.saveRecord()) return false;
      // saving or discarding a record being added can make the row count smaller
      this.cur = { row: Math.max(0, Math.min(this.rowCount - 1, row)), col };
      if (this.cur.row < this.data.count) await this.data.load(this.cur.row, this.cur.row + 1);
      this.loadEditor();
      void this.refreshLookup();
    }
    if (o.edit) this.startEdit();
    this.scrollIntoView();
    this.render();
    this.focus();
    this.host.changed();
    return true;
  }

  /** After the records were read again (sort, filter, refresh): to `row` (default the first record), buffer dropped. */
  async reset(row = 0): Promise<void> {
    this.discardRecord();
    this.selection = null;
    this.resetWidths();
    this.loadLayout();
    this.cur = { row: Math.max(0, Math.min(this.rowCount - 1, row)), col: Math.min(this.cur.col, Math.max(0, this.fields.length - 1)) };
    if (!this.visible().includes(this.cur.col) && this.visible().length) this.cur.col = this.visible()[0];
    if (this.cur.row < this.data.count) await this.data.load(this.cur.row, this.cur.row + 1);
    this.loadEditor();
    this.scrollIntoView();
    this.render();
    this.host.changed();
  }

  private startEdit(): void {
    if (this.editor.readOnly) return;
    this.mode = 'edit';
    const n = this.editor.value.length;
    this.editor.setSelectionRange(n, n);
  }

  private onInput(): void {
    this.mode = 'edit';
    if (this.bufferRow !== this.cur.row) {
      this.bufferRow = this.cur.row;
      this.buffer = {};
      this.render();   // the pencil, and the new-record row moves down when a record is being added
      this.host.changed();
    }
  }

  /** Esc: the first undoes the field, the next one (or the first, when the field is unchanged) the whole record. */
  private undo(): void {
    if (this.editor.value !== this.fieldStart) {
      this.editor.value = this.fieldStart;
      this.mode = 'select';
      this.editor.select();
      if (this.bufferRow === this.cur.row && !Object.keys(this.buffer).length) this.discardRecord();
    } else if (this.bufferRow !== null) {
      this.discardRecord();
      this.cur.row = Math.min(this.cur.row, this.rowCount - 1);
      this.loadEditor();
    }
    this.render();
    this.host.changed();
  }

  private toggleCheck(): void {
    const { row, col } = this.cur;
    if (this.fields[col]?.type !== 'yesno' || this.data.readOnly) return;
    const v = this.values(row)?.[col] ?? 0;
    this.setValue(col, v !== null && Number(v) !== 0 ? 0 : 1);
    this.render();
    this.host.changed();
  }

  // -- deleting --------------------------------------------------------------------------------------------------------

  /** Deletes the selected records (or the current one) after asking. */
  async deleteRecords(): Promise<void> {
    if (this.data.readOnly) return;
    const sel = this.selection ?? { from: this.cur.row, to: this.cur.row };
    const to = Math.min(sel.to, this.data.count - 1);
    if (this.bufferRow !== null && this.bufferRow >= sel.from && this.bufferRow <= sel.to) this.discardRecord();
    else if (!await this.leaveRecord()) return;
    const n = to - sel.from + 1;
    if (n <= 0) { await this.reset(this.cur.row); return; }
    const answer = await messageBox98(this.doc, {
      prompt: `You are about to delete ${n} record(s).\n\nIf you click Yes, you won't be able to undo this Delete operation.\nAre you sure you want to delete these records?`,
      title: 'VibeDB', buttons: vbYesNo | vbQuestion,
    });
    this.focus();
    if (answer !== vbYes) return;
    try {
      await this.data.remove(sel.from, to + 1);
    } catch (e) {
      await this.message(this.data.errorText(e, true));
    }
    await this.reset(sel.from);
  }

  // -- keyboard --------------------------------------------------------------------------------------------------------

  private onKey(e: KeyboardEvent): void {
    const vis = () => this.visible();
    const colAt = (p: number) => { const v = vis(); return v[Math.max(0, Math.min(v.length - 1, p))]; };
        const edit = this.mode === 'edit';
    // targets are worked out when the move runs: keys pressed while an earlier move is still saving add up
    const go = (to: (row: number, col: number) => [number, number]) => {
      e.preventDefault();
      void this.run(() => this.go(...to(this.cur.row, this.cur.col)));
    };
    const next = (dir: 1 | -1) => go((row, col) => {
      const v = vis(), p = v.indexOf(col);
      if (dir === 1) return p < v.length - 1 ? [row, v[p + 1]] : [row + 1, v[0]];
      return p > 0 ? [row, v[p - 1]] : row > 0 ? [row - 1, v[v.length - 1]] : [row, col];
    });
    const lastRecord = () => Math.max(0, this.rowCount - (this.data.readOnly ? 1 : 2));
    if (this.dropdown && ['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) {
      e.preventDefault();
      if (e.key === 'Enter') this.dropdown.pick(); else this.dropdown.move(e.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (this.data.readOnly && this.data.source && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      if (!this.warned) { this.warned = true; void this.message(this.data.readOnlyReason!).then(() => { this.warned = false; }); }
      return;
    }
    if (this.pending > 0 && this.typeWhileBusy(e)) return;
    const mask = this.maskOf(this.cur.col);
    if (mask && this.maskKey(e, mask)) return;
    switch (e.key) {
      case 'Tab': next(e.shiftKey ? -1 : 1); return;
      case 'Enter':
        if (e.ctrlKey && this.fields[this.cur.col]?.type === 'memo' && !this.editor.readOnly) {
          e.preventDefault();
          this.editor.setRangeText('\n', this.editor.selectionStart, this.editor.selectionEnd, 'end');
          this.onInput();
        } else if (e.shiftKey) { e.preventDefault(); void this.run(async () => { await this.leaveRecord(); this.render(); }); }
        else next(1);
        return;
      case 'ArrowDown':
        if (e.altKey) { e.preventDefault(); this.toggleDropdown(); return; }
        go((row, col) => [row + 1, col]); return;
      case 'ArrowUp': go((row, col) => [row - 1, col]); return;
      case 'PageDown': go((row, col) => [row + this.pageRows, col]); return;
      case 'PageUp': go((row, col) => [row - this.pageRows, col]); return;
      case 'ArrowRight': if (!edit) next(1); return;
      case 'ArrowLeft': if (!edit) next(-1); return;
      case 'Home':
        if (e.ctrlKey) go(() => [0, colAt(0)]); else if (!edit) go(row => [row, colAt(0)]);
        return;
      case 'End':
        if (e.ctrlKey) go(() => [lastRecord(), colAt(Infinity)]); else if (!edit) go(row => [row, colAt(Infinity)]);
        return;
      case 'F2':
        e.preventDefault();
        if (edit) { this.mode = 'select'; this.editor.select(); } else this.startEdit();
        return;
      case 'F4': e.preventDefault(); this.toggleDropdown(); return;
      case 'Escape': e.preventDefault(); this.undo(); return;
      case 'Delete':
        if (this.selection) { e.preventDefault(); void this.run(() => this.deleteRecords()); }
        return;
      case ' ':
        if (e.shiftKey && !edit) { e.preventDefault(); this.selection = { from: this.cur.row, to: this.cur.row }; this.render(); return; }
        if (this.fields[this.cur.col]?.type === 'yesno') { e.preventDefault(); this.toggleCheck(); }
    }
  }

  private toggleDropdown(): void {
    if (this.dropdown) { this.dropdown.close(); return; }
    const l = this.data.lookup(this.cur.col);
    if (!l || this.readOnlyCol(this.cur.col)) return;
    this.dropdown = openLookupDropdown(this.editor, l, this.editor.value, text => {
      this.editor.value = text;
      this.onInput();
      this.editor.select();
    }, () => { this.dropdown = null; });
  }

  // -- mouse -----------------------------------------------------------------------------------------------------------

  /** The cell or record selector under a mouse event. */
  private hit(e: MouseEvent): { row: number; col: number | null; header: boolean } | null {
    const t = (e.target as Element).closest<HTMLElement>('[data-row], [data-col]');
    if (!t || !this.el.contains(t)) return null;
    const header = !!t.closest('.ds-head');
    return { row: header ? this.cur.row : Number(t.dataset.row), col: t.dataset.col === undefined ? null : Number(t.dataset.col), header };
  }

  private onMouseDown(e: MouseEvent): void {
    if (e.target === this.editor) return;
    const at = this.hit(e);
    if (!at) { e.preventDefault(); this.focus(); return; }
    e.preventDefault();
    if (e.button !== 0) return;
    if (at.col === null) {   // a record selector: selects records (Shift: a range from the current one)
      const anchor = this.selection && e.shiftKey ? (this.selection.from === this.cur.row ? this.selection.from : this.selection.to) : at.row;
      void this.run(async () => {
        if (await this.go(at.row, this.cur.col)) {
          this.selection = { from: Math.min(anchor, at.row), to: Math.max(anchor, at.row) };
          this.render();
        }
      });
      return;
    }
    if (at.header) {   // a column header: selects the column (Shift: a range from the one selected before)
      const col = at.col!;
      const anchor = e.shiftKey && this.colSelection ? this.colAnchor : col;
      void this.run(async () => {
        if (!await this.go(this.cur.row, col)) return;
        this.colAnchor = anchor;
        this.colSelection = { from: anchor, to: col };
        this.selection = null;
        this.render();
        this.host.changed();
      });
      return;
    }
    const isCheck = (e.target as Element).matches('input[type=checkbox]');
    void this.run(async () => {
      if (!await this.go(at.row, at.col!, { edit: !at.header })) return;
      if (isCheck) this.toggleCheck();
    });
  }

  private onContextMenu(e: MouseEvent): void {
    const at = this.hit(e);
    e.preventDefault();
    if (!at || at.col === null) return;
    void this.run(async () => {
      if (at.header && !this.isColSelected(at.col!)) {
        if (!await this.go(this.cur.row, at.col!)) return;
        this.colSelection = { from: at.col!, to: at.col! };
        this.colAnchor = at.col!;
        this.render();
      } else if (!at.header && !await this.go(at.row, at.col!)) return;
      this.host.contextMenu(e, at.header ? 'header' : 'cell');
    });
  }

  private startResize(e: MouseEvent, col: number): void {
    e.preventDefault();
    e.stopPropagation();
    const x0 = e.clientX, w0 = this.widths[col];
    const move = (ev: MouseEvent) => { this.widths[col] = Math.max(MIN_COL_W, w0 + ev.clientX - x0); this.render(); };
    const up = () => { this.layoutChanged(); this.doc.removeEventListener('mousemove', move, true); this.doc.removeEventListener('mouseup', up, true); };
    this.doc.addEventListener('mousemove', move, true);
    this.doc.addEventListener('mouseup', up, true);
  }

  /**
   * The partly selected text inside the cell editor, as Filter By Selection takes it: at the start of the value it is
   * Like "sel*", at the end Like "*sel", in the middle Like "*sel*". Null when nothing or the whole value is selected.
   */
  partialSelection(): { text: string; like: 'start' | 'end' | 'any' } | null {
    const f = this.fields[this.cur.col];
    if (!f || !['text', 'memo', 'hyperlink'].includes(f.type) || this.data.lookup(this.cur.col)) return null;
    const v = this.editor.value, a = this.editor.selectionStart, b = this.editor.selectionEnd;
    if (a === b || (a === 0 && b === v.length)) return null;
    const text = v.slice(a, b);
    return { text, like: a === 0 ? 'start' : b === v.length ? 'end' : 'any' };
  }

  /**
   * A character or Backspace typed while a move or save is still running would land in the cell being left (and be lost
   * when the editor is loaded for the next one): it is queued behind them and typed into the cell that is current then.
   */
  private typeWhileBusy(e: KeyboardEvent): boolean {
    if (e.ctrlKey || e.metaKey || e.altKey || (e.key.length !== 1 && e.key !== 'Backspace')) return false;
    e.preventDefault();
    const key = e.key;
    void this.run(async () => {
      const ed = this.editor;
      if (ed.readOnly) return;
      const ev = new KeyboardEvent('keydown', { key, cancelable: true });
      const mask = this.maskOf(this.cur.col);
      if (mask) { this.maskKey(ev, mask); return; }
      if (key === 'Backspace') {
        if (this.mode === 'select') ed.value = '';
        else if (ed.selectionStart !== ed.selectionEnd) ed.setRangeText('', ed.selectionStart, ed.selectionEnd, 'end');
        else if (ed.selectionStart > 0) ed.setRangeText('', ed.selectionStart - 1, ed.selectionStart, 'end');
      } else if (this.mode === 'select') { ed.value = key; ed.setSelectionRange(1, 1); }
      else ed.setRangeText(key, ed.selectionStart, ed.selectionEnd, 'end');
      this.onInput();
    });
    return true;
  }

  /** Typing in a lookup cell completes the text with the first list item that starts with it (the rest stays selected). */
  private autoComplete(e: Event): void {
    const col = this.cur.col, l = this.data.lookup(col);
    if (!l || !(e instanceof InputEvent) || e.inputType !== 'insertText' || this.editor.readOnly) return;
    const ed = this.editor, typed = ed.value;
    if (!typed || ed.selectionStart !== typed.length) return;
    const lower = typed.toLowerCase();
    const hit = l.rows.map(r => r[l.shown]).find(v => v !== null && typeof v !== 'object' && String(v).toLowerCase().startsWith(lower));
    if (hit === undefined) return;
    const full = typed + String(hit).slice(typed.length);
    if (full === typed) return;
    ed.value = full;
    ed.setSelectionRange(typed.length, full.length);
  }

  private refreshing = false;
  /** Reads the current cell's lookup list again, as the editor gets the focus (the row source may have changed). */
  private async refreshLookup(): Promise<void> {
    const col = this.cur.col;
    if (this.refreshing || !this.data.lookup(col)) return;
    this.refreshing = true;
    try {
      if (await this.data.reloadLookup(col)) {
        if (this.dropdown) { this.dropdown.close(); }
        this.render();
      }
    } catch (e) {
      this.host.error(e);
    } finally {
      this.refreshing = false;
    }
  }

  /** The Input Mask the editor enforces in field `col` (a Text field with a mask, not the Password one), or null. */
  private maskOf(col: number): InputMask | null {
    const f = this.fields[col];
    if (!f?.inputMask || f.type !== 'text' || this.data.lookup(col)) return null;
    const m = parseMask(f.inputMask);
    return m && !m.password ? m : null;
  }

  private isPassword(col: number): boolean {
    const f = this.fields[col];
    return !!f?.inputMask && f.type === 'text' && parseMask(f.inputMask)?.password === true;
  }

  /** Keys in a masked cell: characters fill the slots, Backspace and Delete clear them (nothing else changes the text). */
  private maskKey(e: KeyboardEvent, m: InputMask): boolean {
    if (this.editor.readOnly || e.ctrlKey || e.metaKey || e.altKey) return false;
    const ed = this.editor;
    const all = this.mode === 'select';
    let display = ed.value || emptyDisplay(m);
    let a = ed.selectionStart, b = ed.selectionEnd;
    const apply = (d: string, caret: number) => {
      e.preventDefault();
      ed.value = d;
      ed.setSelectionRange(caret, caret);
      this.onInput();
    };
    if (all) { display = emptyDisplay(m); a = b = firstSlot(m); }
    const clearRange = () => {
      const cells = display.split('');
      for (let i = a; i < b; i++) if (m.tokens[i]?.slot) cells[i] = m.placeholder;
      return cells.join('');
    };
    if (e.key === 'Backspace' || e.key === 'Delete') {
      if (all) { apply(display, a); this.mode = 'edit'; return true; }
      if (a !== b) { apply(clearRange(), a); return true; }
      const r = e.key === 'Backspace' ? deleteBack(m, display, a) : deleteForward(m, display, a);
      apply(r.display, r.caret);
      return true;
    }
    if (e.key.length !== 1) return false;
    if (a !== b && !all) { display = clearRange(); b = a; }
    const r = insertChar(m, display, a, e.key);
    e.preventDefault();   // a character the mask does not take is ignored
    if (r) apply(r.display, r.caret);
    return true;
  }

  private onPaste(e: ClipboardEvent): void {
    const m = this.maskOf(this.cur.col);
    if (!m) return;
    e.preventDefault();
    if (this.editor.readOnly) return;
    const d = fillFromText(m, e.clipboardData?.getData('text') ?? '');
    if (d === null) return;
    this.editor.value = d;
    this.onInput();
  }

  /** Whether the current cell can be edited at all. */
  get cellEditable(): boolean { return !this.readOnlyCol(this.cur.col) && this.fields[this.cur.col]?.type !== 'yesno'; }

  /** Puts `text` into the current cell as typed and saves the record (Replace). False (after saying why) when it was refused. */
  async replaceCurrent(text: string): Promise<boolean> {
    if (!this.cellEditable) return false;
    this.editor.value = text;
    this.onInput();
    if (!await this.commitField()) return false;
    const ok = await this.saveRecord();
    this.loadEditor();
    this.render();
    this.host.changed();
    return ok;
  }

  /** The value of the current cell (saved value with the buffer on top). */
  currentValue(): DbValue {
    return this.values(this.cur.row)?.[this.cur.col] ?? null;
  }
}
