// The Database Window: the open database's objects by category (Objects bar on the left, the list on the right) with
// Open / Design / New / Delete. It is an MDI child of the main window; closing it closes the database.

import { createMdiWindow, type MdiWindow } from '@vb/ui98/mdiWindow';
import { h } from '@vb/ui98/dom';
import { messageBox98, vbYes } from '@vb/ui98/dialogs';
import { BIG_ICONS, ICONS, iconUrl } from './icons';

export type Category = 'table' | 'query' | 'form' | 'report' | 'module';
export const CATEGORIES: readonly Category[] = ['table', 'query', 'form', 'report', 'module'];

const LABEL: Record<Category, string> = { table: 'Tables', query: 'Queries', form: 'Forms', report: 'Reports', module: 'Modules' };
const SINGULAR: Record<Category, string> = { table: 'table', query: 'query', form: 'form', report: 'report', module: 'module' };

export type CreateHow = 'design' | 'wizard' | 'data';

/** The "Create ..." shortcuts at the top of each list. */
const SHORTCUTS: Record<Category, { how: CreateHow; text: string; icon: string }[]> = {
  table: [
    { how: 'design', text: 'Create table in Design view', icon: ICONS.design },
    { how: 'wizard', text: 'Create table by using wizard', icon: ICONS.wizard },
    { how: 'data', text: 'Create table by entering data', icon: ICONS.newItem },
  ],
  query: [
    { how: 'design', text: 'Create query in Design view', icon: ICONS.design },
    { how: 'wizard', text: 'Create query by using wizard', icon: ICONS.wizard },
  ],
  form: [
    { how: 'design', text: 'Create form in Design view', icon: ICONS.design },
    { how: 'wizard', text: 'Create form by using wizard', icon: ICONS.wizard },
  ],
  report: [
    { how: 'design', text: 'Create report in Design view', icon: ICONS.design },
    { how: 'wizard', text: 'Create report by using wizard', icon: ICONS.wizard },
  ],
  module: [],
};

export interface DatabaseWindowActions {
  list(cat: Category): Promise<string[]>;
  open(cat: Category, name: string): void;
  design(cat: Category, name: string): void;
  create(cat: Category, how: CreateHow): void;
  remove(cat: Category, name: string): Promise<void>;
  rename(cat: Category, from: string, to: string): Promise<void>;
  /** Closing the window closes the database. */
  close(): void;
  error(e: unknown): void;
}

export class DatabaseWindow {
  readonly win: MdiWindow;
  private category: Category = 'table';
  private selected: string | null = null;
  /** The selected "Create … by …" shortcut row (its index), when no object is selected. */
  private shortcut: number | null = null;
  private names: string[] = [];
  private readonly list: HTMLElement;
  private readonly catButtons = new Map<Category, HTMLElement>();
  private readonly toolButtons: Record<'open' | 'design' | 'new' | 'delete', HTMLButtonElement>;
  private renaming = false;
  private closingFromCode = false;

  constructor(mdiHost: HTMLElement, dbName: string, private readonly actions: DatabaseWindowActions) {
    this.win = createMdiWindow(mdiHost, {
      title: `${dbName} : Database`, icon: iconUrl(ICONS.database), x: 12, y: 12, width: 470, height: 310, resizable: true,
    });
    this.win.onClose = () => {
      if (!this.closingFromCode) actions.close();
      return true;
    };

    const tbtn = (label: string, icon: string, onclick: () => void) => {
      const b = h('button', { class: 'dbw-tool', onclick }) as HTMLButtonElement;
      b.innerHTML = icon;
      b.append(h('span', {}, label));
      return b;
    };
    this.toolButtons = {
      open: tbtn('Open', ICONS.open, () => this.openSelected()),
      design: tbtn('Design', ICONS.design, () => this.designSelected()),
      new: tbtn('New', ICONS.newItem, () => actions.create(this.category, 'design')),
      delete: tbtn('', ICONS.delete, () => void this.deleteSelected()),
    };
    this.toolButtons.delete.title = 'Delete';
    const toolbar = h('div', { class: 'dbw-toolbar' },
      this.toolButtons.open, this.toolButtons.design, this.toolButtons.new, h('span', { class: 'dbw-sep' }), this.toolButtons.delete);

    const bar = h('div', { class: 'dbw-objects' }, h('div', { class: 'dbw-objects-title' }, 'Objects'));
    for (const c of CATEGORIES) {
      const b = h('button', { class: 'dbw-cat', onclick: () => void this.show(c) });
      b.innerHTML = BIG_ICONS[c];
      b.append(h('span', {}, LABEL[c]));
      this.catButtons.set(c, b);
      bar.append(b);
    }

    this.list = h('div', { class: 'dbw-list', tabindex: '0', role: 'listbox' });
    this.list.addEventListener('keydown', e => this.onKey(e));
    this.list.addEventListener('mousedown', e => { if (e.target === this.list) this.select(null); });
    this.win.body.classList.add('dbw');
    this.win.body.append(toolbar, h('div', { class: 'dbw-main' }, bar, this.list));
    void this.show('table');
  }

  get currentCategory(): Category { return this.category; }
  get selectedName(): string | null { return this.selected; }

  /** Shows `cat` (and re-reads its objects). */
  async show(cat: Category): Promise<void> {
    if (this.category !== cat) { this.selected = null; this.shortcut = null; }
    this.category = cat;
    for (const [c, b] of this.catButtons) b.classList.toggle('active', c === cat);
    try {
      this.names = await this.actions.list(cat);
    } catch (e) {
      this.names = [];
      this.actions.error(e);
    }
    if (this.selected && !this.names.some(n => n.toLowerCase() === this.selected!.toLowerCase())) this.selected = null;
    this.render();
  }

  refresh(): Promise<void> { return this.show(this.category); }

  /** Closes the window without asking to close the database (the database is closing). */
  dispose(): void {
    this.closingFromCode = true;
    this.win.close();
  }

  private render(): void {
    this.list.textContent = '';
    SHORTCUTS[this.category].forEach((s, i) => {
      const row = this.row(s.icon, s.text, 'dbw-shortcut');
      row.dataset.shortcut = String(i);
      row.classList.toggle('selected', i === this.shortcut);
      row.addEventListener('dblclick', () => this.actions.create(this.category, s.how));
      row.addEventListener('mousedown', () => this.selectShortcut(i));
      this.list.append(row);
    });
    for (const name of this.names) {
      const row = this.row(ICONS[this.category], name, 'dbw-item');
      row.dataset.name = name;
      row.classList.toggle('selected', name === this.selected);
      row.addEventListener('mousedown', e => { this.select(name); this.dragObject(e, this.category, name); });
      row.addEventListener('dblclick', () => this.actions.open(this.category, name));
      this.list.append(row);
    }
    this.syncTools();
  }

  /**
   * Dragging an object out of the window: a ghost follows the pointer and, on release, a bubbling `vdb-drop` event
   * ({ category, name }) goes to the element under it (Form Design takes a form dropped on a section as a subform).
   */
  private dragObject(e: MouseEvent, category: Category, name: string): void {
    if (e.button !== 0) return;
    const doc = this.win.el.ownerDocument;
    const sx = e.clientX, sy = e.clientY;
    let ghost: HTMLElement | null = null;
    const move = (ev: MouseEvent) => {
      if (!ghost && Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) < 5) return;
      if (!ghost) { ghost = h('div', { class: 'fd-drag-ghost' }, name); doc.body.append(ghost); }
      ghost.style.left = `${ev.clientX + 8}px`;
      ghost.style.top = `${ev.clientY + 8}px`;
    };
    const up = (ev: MouseEvent) => {
      doc.removeEventListener('mousemove', move, true);
      doc.removeEventListener('mouseup', up, true);
      if (!ghost) return;
      ghost.remove();
      const target = doc.elementFromPoint?.(ev.clientX, ev.clientY);
      target?.dispatchEvent(new CustomEvent('vdb-drop', { bubbles: true, detail: { category, name, clientX: ev.clientX, clientY: ev.clientY } }));
    };
    doc.addEventListener('mousemove', move, true);
    doc.addEventListener('mouseup', up, true);
  }

  private row(icon: string, text: string, cls: string): HTMLElement {
    const ic = h('span', { class: 'dbw-icon' });
    ic.innerHTML = icon;
    return h('div', { class: `dbw-row ${cls}` }, ic, h('span', { class: 'dbw-label' }, text));
  }

  private select(name: string | null): void {
    this.selected = name;
    this.shortcut = null;
    this.paintSelection();
  }

  private selectShortcut(i: number): void {
    this.selected = null;
    this.shortcut = i;
    this.paintSelection();
  }

  private paintSelection(): void {
    for (const r of this.list.querySelectorAll<HTMLElement>('.dbw-item')) r.classList.toggle('selected', r.dataset.name === this.selected);
    for (const r of this.list.querySelectorAll<HTMLElement>('.dbw-shortcut')) r.classList.toggle('selected', Number(r.dataset.shortcut) === this.shortcut);
    this.syncTools();
  }

  private syncTools(): void {
    const has = this.selected !== null;
    // a selected shortcut opens (runs) with Open or Design, like double-clicking it
    for (const b of [this.toolButtons.open, this.toolButtons.design]) b.disabled = !has && this.shortcut === null;
    this.toolButtons.delete.disabled = !has;
    // a module has no Open: it opens in its code window, which is its Design view
    this.toolButtons.open.style.display = this.category === 'module' ? 'none' : '';
  }

  private runShortcut(): boolean {
    const s = this.shortcut === null ? undefined : SHORTCUTS[this.category][this.shortcut];
    if (s) this.actions.create(this.category, s.how);
    return !!s;
  }

  private openSelected(): void {
    if (this.selected) this.actions.open(this.category, this.selected);
    else this.runShortcut();
  }

  private designSelected(): void {
    if (this.selected) this.actions.design(this.category, this.selected);
    else this.runShortcut();
  }

  private async deleteSelected(): Promise<void> {
    const name = this.selected;
    if (!name) return;
    const doc = this.list.ownerDocument;
    const ok = await messageBox98(doc, {
      prompt: `Do you want to delete the ${SINGULAR[this.category]} '${name}'?`, title: 'VibeDB', buttons: 4 + 48,
    });
    if (ok !== vbYes) return;
    try {
      await this.actions.remove(this.category, name);
    } catch (e) {
      this.actions.error(e);
    }
    this.selected = null;
    await this.refresh();
  }

  private onKey(e: KeyboardEvent): void {
    if (this.renaming) return;
    // shortcuts and objects form one list: shortcuts first
    const nShort = SHORTCUTS[this.category].length;
    const total = nShort + this.names.length;
    const i = this.shortcut !== null ? this.shortcut : this.selected === null ? -1 : nShort + this.names.indexOf(this.selected);
    const go = (j: number) => {
      if (!total) return;
      j = Math.max(0, Math.min(total - 1, j));
      if (j < nShort) this.selectShortcut(j); else this.select(this.names[j - nShort]);
    };
    switch (e.key) {
      case 'ArrowDown': go(i + 1); break;
      case 'ArrowUp': go(i < 0 ? 0 : i - 1); break;
      case 'Home': go(0); break;
      case 'End': go(total - 1); break;
      case 'Enter': this.openSelected(); break;
      case 'Delete': void this.deleteSelected(); break;
      case 'F2': this.startRename(); break;
      default: return;
    }
    e.preventDefault();
  }

  /** F2: the name becomes a text box; Enter renames, Escape cancels. */
  private startRename(): void {
    const name = this.selected;
    const row = name && [...this.list.querySelectorAll<HTMLElement>('.dbw-item')].find(r => r.dataset.name === name);
    if (!name || !row) return;
    const label = row.querySelector('.dbw-label')!;
    const input = h('input', { type: 'text', class: 'dbw-rename', value: name }) as HTMLInputElement;
    label.replaceWith(input);
    input.select();
    this.renaming = true;
    let finished = false;
    const finish = async (commit: boolean) => {
      if (finished) return;
      finished = true;
      this.renaming = false;
      const to = input.value.trim();
      if (commit && to && to !== name) {
        try {
          await this.actions.rename(this.category, name, to);
          this.selected = to;
        } catch (e) {
          this.actions.error(e);
        }
      }
      await this.refresh();
      this.list.focus();
    };
    input.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter') void finish(true);
      else if (e.key === 'Escape') void finish(false);
    });
    input.addEventListener('blur', () => void finish(true));
  }
}
