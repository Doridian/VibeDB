// "Create table by entering data": a blank datasheet with Field1..Field10 columns. Double-click a heading to rename it;
// saving asks for a name, guesses the types and creates the table (see dataEntryModel.ts).

import { h } from '@vb/ui98/dom';
import { inputBox98, messageBox98, vbCancel, vbNo, vbYes } from '@vb/ui98/dialogs';
import { createMdiWindow, type MdiWindow } from '@vb/ui98/mdiWindow';
import { parseDbError } from '../backend/vdbApi';
import { ICONS, iconUrl } from '../shell/icons';
import type { SchemaStore } from '../schema/schemaStore';
import type { VdbFile } from '../db/vdbFile';
import { DESIGN_ICONS } from './designIcons';
import { ENTRY_COLUMNS, ENTRY_ROWS, saveEnteredData, type EntryColumn } from './dataEntryModel';
import { freshTableName, type SavePrompts } from './saveFlow';
import './tableDesign.css';

export interface DataEntryOptions {
  mdiHost: HTMLElement;
  schema: SchemaStore;
  vdb: VdbFile;
  offset: number;
  /** The table was created. */
  onSaved(name: string): void;
  onError(e: unknown): void;
}

export interface DataEntry { win: MdiWindow; readonly dirty: boolean; save(): Promise<boolean> }

const TITLE = 'VibeDB';

export async function openDataEntry(o: DataEntryOptions): Promise<DataEntry> {
  return new DataEntryWindow(o, await freshTableName(o.schema));
}

class DataEntryWindow implements DataEntry {
  readonly win: MdiWindow;
  private readonly doc: Document;
  private readonly columns: EntryColumn[] = [];
  private readonly body = h('tbody');
  private readonly head = h('tr');
  private closing = false;
  private saving = false;

  constructor(private readonly o: DataEntryOptions, title: string) {
    this.doc = o.mdiHost.ownerDocument;
    for (let c = 1; c <= ENTRY_COLUMNS; c++) this.columns.push({ name: `Field${c}`, cells: Array(ENTRY_ROWS).fill('') });
    this.win = createMdiWindow(o.mdiHost, {
      title: `${title} : Table`, icon: iconUrl(ICONS.table), x: 12 + (o.offset % 8) * 24, y: 12 + (o.offset % 8) * 24,
      width: 640, height: 400, resizable: true,
    });
    this.buildGrid();
    const save = h('button', { class: 'dbw-tool', title: 'Save', 'aria-label': 'Save', type: 'button' }) as HTMLButtonElement;
    save.innerHTML = DESIGN_ICONS.save;
    save.addEventListener('click', () => this.fire(this.save()));
    const grid = h('table', { class: 'de-grid' }, h('thead', {}, this.head), this.body);
    this.win.body.classList.add('td');
    this.win.body.append(h('div', { class: 'dbw-toolbar td-toolbar' }, save), h('div', { class: 'td-upper' }, grid));
    this.win.onClose = () => this.onClose();
    this.win.el.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); this.fire(this.save()); }
    });
  }

  get dirty(): boolean { return this.columns.some(c => c.cells.some(t => t.trim() !== '')); }

  private fire(p: Promise<unknown>): void { p.catch(e => this.o.onError(e)); }

  private buildGrid(): void {
    this.head.append(h('th', { class: 'td-sel' }));
    this.columns.forEach((col, c) => {
      const th = h('th', { class: 'de-head', title: 'Double-click to rename the column' }, col.name);
      th.addEventListener('dblclick', () => this.rename(th, c));
      this.head.append(th);
    });
    for (let r = 0; r < ENTRY_ROWS; r++) {
      const tr = h('tr', {}, h('td', { class: 'td-sel' }));
      this.columns.forEach((col, c) => {
        const input = h('input', { type: 'text', class: 'td-in', dataset: { r: String(r), c: String(c) } }) as HTMLInputElement;
        input.addEventListener('input', () => { col.cells[r] = input.value; });
        input.addEventListener('keydown', e => this.onKey(e, r, c));
        tr.append(h('td', {}, input));
      });
      this.body.append(tr);
    }
  }

  private cell(r: number, c: number): HTMLInputElement | null {
    return this.body.querySelector<HTMLInputElement>(`input[data-r="${r}"][data-c="${c}"]`);
  }

  private onKey(e: KeyboardEvent, r: number, c: number): void {
    const to = e.key === 'ArrowDown' ? [r + 1, c] : e.key === 'ArrowUp' ? [r - 1, c]
      : e.key === 'Enter' ? (c + 1 < ENTRY_COLUMNS ? [r, c + 1] : [r + 1, 0]) : null;
    const target = to && this.cell(to[0], to[1]);
    if (!target) return;
    e.preventDefault();
    target.focus();
    target.select();
  }

  private rename(th: HTMLElement, c: number): void {
    const input = h('input', { type: 'text', class: 'td-in de-rename', maxlength: '64', value: this.columns[c].name }) as HTMLInputElement;
    th.textContent = '';
    th.append(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (commit: boolean) => {
      if (done) return;
      done = true;
      if (commit && input.value.trim()) this.columns[c].name = input.value.trim();
      th.textContent = this.columns[c].name;
    };
    input.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true);
      else if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
  }

  private prompts(): SavePrompts {
    const doc = this.doc;
    const msg = (prompt: string, buttons: number) => messageBox98(doc, { prompt, title: TITLE, buttons });
    return {
      askName: async s => (await inputBox98(doc, { prompt: 'Enter a name for the new table:', title: 'Save As', defaultText: s })).trim() || null,
      askCreateKey: async () => {
        const a = await msg('There is no primary key defined.\n\nAlthough a primary key is not required, it is highly recommended: a table without one cannot be related to others in the best way.\n\nDo you want to create a primary key now?', 3 + 32);
        return a === vbYes ? true : a === vbNo ? false : null;
      },
      confirmLoss: async () => true,
      showProblems: async m => { await msg(m.join('\n'), 48); },
      showError: async e => { await msg(parseDbError(e).message, 16); },
    };
  }

  async save(): Promise<boolean> {
    if (this.saving) return false;
    this.saving = true;
    try {
      const r = await saveEnteredData(this.columns, this.o.schema, this.o.vdb, this.prompts());
      if (r.result === 'empty') {
        await messageBox98(this.doc, { prompt: 'The table has no data to save. Enter some data first.', title: TITLE, buttons: 48 });
        return false;
      }
      if (r.result !== 'saved') return false;
      this.o.onSaved(r.name!);
      this.closing = true;
      this.win.close();
      return true;
    } finally {
      this.saving = false;
    }
  }

  private onClose(): boolean {
    if (this.closing || !this.dirty) return true;
    this.fire((async () => {
      const a = await messageBox98(this.doc, { prompt: 'Do you want to save changes to the design of this table?', title: TITLE, buttons: 3 + 32 });
      if (a === vbCancel) return;
      if (a === vbYes) { await this.save(); return; }
      this.closing = true;
      this.win.close();
    })());
    return false;
  }
}
