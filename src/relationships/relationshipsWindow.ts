// The Relationships window: a canvas of field lists (one per table) with a join line for every relationship between
// them. Dragging a field of one list onto a field of another makes a new relationship; double-clicking a line edits it.
// It is an MDI child of the main window and works through a RelationshipApi, so it knows nothing about SQLite.

import { createMdiWindow, type MdiWindow } from '@vb/ui98/mdiWindow';
import { h } from '@vb/ui98/dom';
import { messageBox98, vbCancel, vbNo, vbYes } from '@vb/ui98/dialogs';
import { popupMenu, type PopupItem } from '@vb/ui98/popup';
import { iconUrl } from '../shell/icons';
import { primaryKey, type TableDef } from '../schema/types';
import type { Relationship, RelationshipApi, RelationshipKind } from '../schema/relationshipTypes';
import { editRelationshipDialog, showTableDialog } from './relationshipDialogs';
import { REL_ICONS } from './relationshipIcons';
import { allTables, directTables, joinRoute, LayoutModel, type ListBox } from './layoutModel';
import './relationships.css';

const TITLE = 'Relationships';
const APP = 'VibeDB';
const SVG_NS = 'http://www.w3.org/2000/svg';
const DRAG_START = 3;

export interface RelationshipsWindowOptions {
  mdiHost: HTMLElement;
  api: RelationshipApi;
  /** User tables and their designs (field names, types, primary key / unique indexes for the bold key fields). */
  tables(): Promise<string[]>;
  tableDef(name: string): Promise<TableDef | null>;
  /** Context menu "Table Design". */
  openDesign(table: string): void;
  onError(e: unknown): void;
}

export interface RelationshipsWindow {
  win: MdiWindow;
  refresh(): Promise<void>;
  /** True when lists were moved, added or hidden since the layout was last saved. */
  readonly dirty: boolean;
  saveLayout(): Promise<void>;
}

export async function openRelationshipsWindow(o: RelationshipsWindowOptions): Promise<RelationshipsWindow> {
  const w = new RelationshipsView(o);
  await w.load();
  return w;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const key = (name: string) => name.toLowerCase();

const svgEl = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string> = {}): SVGElementTagNameMap[K] => {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};

class RelationshipsView implements RelationshipsWindow {
  readonly win: MdiWindow;
  private readonly doc: Document;
  private readonly model = new LayoutModel();
  private rels: Relationship[] = [];
  private kinds = new Map<string, RelationshipKind>();
  private defs = new Map<string, TableDef | null>();
  private tableNames: string[] = [];
  private readonly lists = new Map<string, HTMLElement>();
  private readonly canvas: HTMLElement;
  private readonly surface: HTMLElement;
  private readonly lines: SVGSVGElement;
  private readonly tools: Record<'direct' | 'delete', HTMLButtonElement>;
  private selectedLine: string | null = null;
  private selectedList: string | null = null;
  private closing = false;

  constructor(private readonly o: RelationshipsWindowOptions) {
    this.doc = o.mdiHost.ownerDocument;
    this.win = createMdiWindow(o.mdiHost, { title: TITLE, icon: iconUrl(REL_ICONS.window), x: 30, y: 30, width: 640, height: 420, resizable: true });
    this.win.onClose = () => this.onClose();

    this.lines = svgEl('svg', { class: 'rel-lines' });
    this.surface = h('div', { class: 'rel-surface' }, this.lines);
    this.canvas = h('div', { class: 'rel-canvas', tabindex: '0' }, this.surface);
    this.canvas.addEventListener('mousedown', e => this.onCanvasDown(e));
    this.canvas.addEventListener('keydown', e => { if (e.key === 'Delete') this.fire(this.deleteSelected()); });
    this.canvas.addEventListener('contextmenu', e => this.onCanvasMenu(e));

    this.tools = { direct: this.button(REL_ICONS.showDirect, 'Show Direct Relationships', () => this.showDirect()), delete: this.button(REL_ICONS.delete, 'Delete', () => this.deleteSelected()) };
    const toolbar = h('div', { class: 'dbw-toolbar rel-toolbar' },
      this.button(REL_ICONS.saveLayout, 'Save Layout', () => this.saveLayout()),
      h('span', { class: 'dbw-sep' }),
      this.button(REL_ICONS.showTable, 'Show Table', () => this.showTables()),
      this.tools.direct,
      this.button(REL_ICONS.showAll, 'Show All Relationships', () => this.showAll()),
      this.button(REL_ICONS.clear, 'Clear Layout', () => this.clearLayout()),
      h('span', { class: 'dbw-sep' }),
      this.tools.delete);
    this.win.body.classList.add('rel');
    this.win.body.append(toolbar, this.canvas);
    this.syncTools();
  }

  get dirty(): boolean { return this.model.dirty; }

  private fire(p: Promise<unknown>): void { p.catch(e => this.o.onError(e)); }

  private button(icon: string, title: string, run: () => void | Promise<void>): HTMLButtonElement {
    const b = h('button', { class: 'dbw-tool', title, 'aria-label': title, type: 'button' }) as HTMLButtonElement;
    b.innerHTML = icon;
    b.addEventListener('click', () => this.fire(Promise.resolve(run())));
    return b;
  }

  private syncTools(): void {
    this.tools.direct.disabled = !this.selectedList;
    this.tools.delete.disabled = !this.selectedLine && !this.selectedList;
  }

  // -- loading ---------------------------------------------------------------------------------------------------------

  /** Opens with the saved layout plus every table that is in a relationship; asks for tables when there is nothing to show. */
  async load(): Promise<void> {
    const [layout] = await Promise.all([this.api.layout(), this.readData()]);
    const known = layout.tables.filter(t => this.tableNames.some(n => same(n, t.table ?? t.name)));
    for (const t of known) {
      await this.def(t.table ?? t.name);
      this.model.boxes.push({ ...t });
    }
    for (const t of allTables(this.rels)) await this.addTable(t);
    this.model.markSaved();
    this.render();
    if (!this.model.boxes.length) this.fire(this.showTables());
  }

  async refresh(): Promise<void> {
    this.defs.clear();
    await this.readData();
    this.model.retain(this.tableNames);
    for (const b of this.model.boxes) await this.def(b.table ?? b.name);
    this.render();
  }

  private get api(): RelationshipApi { return this.o.api; }

  private async readData(): Promise<void> {
    [this.rels, this.tableNames] = await Promise.all([this.api.list(), this.o.tables()]);
    this.kinds.clear();
    for (const r of this.rels) if (r.enforce) this.kinds.set(r.name, await this.api.kind(r));
  }

  private async def(table: string): Promise<TableDef | null> {
    if (!this.defs.has(key(table))) this.defs.set(key(table), await this.o.tableDef(table));
    return this.defs.get(key(table))!;
  }

  private fieldNames(table: string): string[] {
    return this.defs.get(key(this.model.tableOf(table)))?.fields.map(f => f.name) ?? [];
  }

  /** Puts `table` on the canvas unless it is there (or does not exist); `copy`: a table already there gets a further list ("Customers_1"). */
  private async addTable(table: string, copy = false): Promise<ListBox | null> {
    const name = this.tableNames.find(n => same(n, table));
    if (!name) return null;
    await this.def(name);
    if (copy && this.model.get(name)) return this.model.addCopy(name, this.fieldNames(name).length);
    return this.model.add(name, this.fieldNames(name).length).box;
  }

  // -- drawing ---------------------------------------------------------------------------------------------------------

  private render(): void {
    for (const el of this.lists.values()) el.remove();
    this.lists.clear();
    for (const b of this.model.boxes) {
      const el = this.listEl(b);
      this.lists.set(key(b.name), el);
      this.surface.append(el);
    }
    this.drawLines();
    this.syncTools();
  }

  private listEl(b: ListBox): HTMLElement {
    const def = this.defs.get(key(b.table ?? b.name));
    // fields of the primary key are bold, and so are those of a unique index (they can be the "one" side of a relationship)
    const pk = new Set((def?.indexes ?? []).filter(ix => ix.primary || ix.unique).flatMap(ix => ix.fields.map(f => key(f.name))));
    const primary = new Set((def ? primaryKey(def)?.fields ?? [] : []).map(f => key(f.name)));
    const row = (name: string, cls = '') => {
      const r = h('div', { class: `rel-field ${cls}`, dataset: { field: name } }, name);
      if (name !== '*') r.addEventListener('mousedown', e => this.startFieldDrag(e, b.name, r));
      return r;
    };
    const body = h('div', { class: 'rel-list-body' }, row('*'), ...this.fieldNames(b.name).map(n => row(n, `${pk.has(key(n)) ? 'rel-key' : ''}${pk.has(key(n)) && !primary.has(key(n)) ? ' rel-unique' : ''}`)));
    body.addEventListener('scroll', () => this.drawLines());
    const title = h('div', { class: 'rel-list-title', title: b.name }, b.name);
    title.addEventListener('mousedown', e => this.startMove(e, b.name));
    const grip = h('div', { class: 'rel-grip' });
    grip.addEventListener('mousedown', e => this.startResize(e, b.name));
    const el = h('div', { class: 'rel-list', dataset: { table: b.name } }, title, body, grip);
    el.addEventListener('mousedown', () => this.selectList(b.name));
    el.addEventListener('contextmenu', e => this.onListMenu(e, b.name));
    this.place(el, b);
    el.classList.toggle('rel-sel', this.selectedList !== null && same(this.selectedList, b.name));
    return el;
  }

  private place(el: HTMLElement, b: ListBox): void {
    Object.assign(el.style, { left: `${b.x}px`, top: `${b.y}px`, width: `${b.width}px`, height: `${b.height}px` });
  }

  private drawLines(): void {
    const ext = this.model.extent();
    this.surface.style.width = `${ext.width}px`;
    this.surface.style.height = `${ext.height}px`;
    this.lines.setAttribute('width', String(ext.width));
    this.lines.setAttribute('height', String(ext.height));
    this.surface.style.minWidth = this.surface.style.minHeight = '100%';
    this.lines.replaceChildren(...this.rels.flatMap(r => this.linkEl(r) ?? []));
  }

  /** The row (0 is "*") of `field` in the list `box`, and that list's scroll offset. */
  private end(box: ListBox, field: string): { box: ListBox; row: number; scroll: number } {
    const i = this.fieldNames(box.name).findIndex(n => same(n, field));
    const body = this.lists.get(key(box.name))?.querySelector<HTMLElement>('.rel-list-body');
    return { box, row: i + 1, scroll: body?.scrollTop ?? 0 };
  }

  /** The lists a relationship runs between: a table related to itself runs from the table's list to its first copy. */
  private endBoxes(r: Relationship): { a: ListBox; b: ListBox } | null {
    const as = this.model.boxesOf(r.table), bs = this.model.boxesOf(r.foreignTable);
    if (!as.length || !bs.length) return null;
    if (same(r.table, r.foreignTable)) return { a: as[0], b: as[1] ?? as[0] };
    return { a: as[0], b: bs[0] };
  }

  private linkEl(r: Relationship): SVGGElement | null {
    const boxes = this.endBoxes(r);
    if (!boxes || !r.fields.length) return null;
    const g = svgEl('g', { class: `rel-link${this.selectedLine && same(this.selectedLine, r.name) ? ' rel-selected' : ''}`, 'data-name': r.name });
    const hits: SVGElement[] = [];
    // one line for every pair of fields; the 1 and the infinity sign go on the first
    r.fields.forEach((f, k) => {
      const route = joinRoute(this.end(boxes.a, f.field), this.end(boxes.b, f.foreignField));
      const d = route.points.map((p, i) => `${i ? 'L' : 'M'}${p.x} ${p.y}`).join(' ');
      const hit = svgEl('path', { class: 'rel-line-hit', d });
      hits.push(hit);
      g.append(svgEl('path', { class: 'rel-line', d }), hit);
      if (k === 0 && r.enforce) {
        const many = this.kinds.get(r.name) !== 'one-to-one';
        g.append(this.mark('1', route.start), this.mark(many ? '∞' : '1', route.end));
      }
    });
    for (const hit of hits) {
      hit.addEventListener('mousedown', e => { e.stopPropagation(); this.selectLine(r.name); });
      hit.addEventListener('dblclick', () => this.fire(this.editExisting(r)));
      hit.addEventListener('contextmenu', e => this.onLineMenu(e as MouseEvent, r));
    }
    return g;
  }

  private mark(text: string, at: { x: number; y: number; dir: 1 | -1 }): SVGTextElement {
    const t = svgEl('text', { class: 'rel-mark', x: String(at.x + at.dir * 4), y: String(at.y - 4), 'text-anchor': at.dir > 0 ? 'start' : 'end' });
    t.textContent = text;
    return t;
  }

  // -- selection -------------------------------------------------------------------------------------------------------

  private selectLine(name: string | null): void {
    this.selectedLine = name;
    if (name) this.selectedList = null;
    this.restyle();
  }

  private selectList(name: string | null): void {
    this.selectedList = name;
    if (name) this.selectedLine = null;
    this.restyle();
  }

  private restyle(): void {
    for (const [k, el] of this.lists) el.classList.toggle('rel-sel', this.selectedList !== null && k === key(this.selectedList));
    this.drawLines();
    this.syncTools();
  }

  private onCanvasDown(e: MouseEvent): void {
    this.canvas.focus();
    const t = e.target as Element;
    if (t === this.canvas || t === this.surface || t.closest('svg')) { this.selectedLine = this.selectedList = null; this.restyle(); }
  }

  // -- mouse: moving, resizing, dragging fields ------------------------------------------------------------------------

  /** Follows the mouse until it is released; `move` gets the distance from where it went down. */
  private track(e: MouseEvent, move: (dx: number, dy: number, ev: MouseEvent) => void, done?: (up: MouseEvent) => void): void {
    e.preventDefault();
    const x0 = e.clientX, y0 = e.clientY;
    const onMove = (ev: MouseEvent) => move(ev.clientX - x0, ev.clientY - y0, ev);
    const onUp = (ev: MouseEvent) => {
      this.doc.removeEventListener('mousemove', onMove, true);
      this.doc.removeEventListener('mouseup', onUp, true);
      done?.(ev);
    };
    this.doc.addEventListener('mousemove', onMove, true);
    this.doc.addEventListener('mouseup', onUp, true);
  }

  private startMove(e: MouseEvent, table: string): void {
    const b = this.model.get(table);
    if (e.button !== 0 || !b) return;
    const { x, y } = b;
    this.track(e, (dx, dy) => {
      if (Math.abs(dx) + Math.abs(dy) < 1) return;
      this.model.move(table, x + dx, y + dy);
      this.place(this.lists.get(key(table))!, b);
      this.drawLines();
    });
  }

  private startResize(e: MouseEvent, table: string): void {
    const b = this.model.get(table);
    if (e.button !== 0 || !b) return;
    e.stopPropagation();
    this.selectList(table);
    const { width, height } = b;
    this.track(e, (dx, dy) => {
      this.model.resize(table, width + dx, height + dy);
      this.place(this.lists.get(key(table))!, b);
      this.drawLines();
    });
  }

  private startFieldDrag(e: MouseEvent, table: string, row: HTMLElement): void {
    if (e.button !== 0) return;
    let over: HTMLElement | null = null;
    const clearOver = () => { over?.classList.remove('rel-drop'); over = null; };
    // the field under the mouse lights up while a field is dragged over it (not the one dragged from, nor the * row)
    this.track(e, (dx, dy, ev) => {
      if (Math.abs(dx) + Math.abs(dy) < DRAG_START) return;
      const t = (ev.target as Element | null)?.closest<HTMLElement>('.rel-field') ?? null;
      const ok = t && t !== row && t.dataset.field !== '*' ? t : null;
      if (ok === over) return;
      clearOver();
      over = ok;
      over?.classList.add('rel-drop');
    }, up => {
      clearOver();
      const target = (up.target as Element | null)?.closest<HTMLElement>('.rel-field');
      const list = target?.closest<HTMLElement>('.rel-list');
      const field = target?.dataset.field;
      if (!target || target === row || !list || !field || field === '*') return;
      this.fire(this.createRelationship(this.model.tableOf(table), row.dataset.field!, this.model.tableOf(list.dataset.table!), field));
    });
  }

  // -- relationships ---------------------------------------------------------------------------------------------------

  /** The table dragged from is the primary ("one") table. */
  private async createRelationship(table: string, field: string, foreignTable: string, foreignField: string): Promise<void> {
    const name = await this.api.suggestName(table, foreignTable);
    await this.edit({
      name, table, foreignTable, fields: [{ field, foreignField }],
      enforce: false, cascadeUpdate: false, cascadeDelete: false, joinType: 1,
    }, undefined);
  }

  private editExisting(r: Relationship): Promise<void> {
    return this.edit(r, r);
  }

  private async edit(initial: Relationship, original: Relationship | undefined): Promise<void> {
    await Promise.all([this.def(initial.table), this.def(initial.foreignTable)]);
    const saved = await editRelationshipDialog(this.doc, {
      initial, isNew: !original,
      fieldsOf: t => this.fieldNames(t),
      kind: r => this.api.kind(r),
      problems: r => this.api.problems(r, original?.name),
      commit: r => this.api.save(r, original?.name),
    });
    if (!saved) return;
    await this.readData();
    this.selectLine(saved.name);
  }

  private async deleteSelected(): Promise<void> {
    if (this.selectedLine) return this.deleteRelationship(this.selectedLine);
    if (this.selectedList) this.hide(this.selectedList);
  }

  private async deleteRelationship(name: string): Promise<void> {
    const a = await messageBox98(this.doc, {
      prompt: 'Are you sure you want to permanently delete the selected relationship from your database?', title: APP, buttons: 4 + 32,
    });
    if (a !== vbYes) return;
    await this.api.remove(name);
    await this.readData();
    this.selectLine(null);
  }

  // -- layout ----------------------------------------------------------------------------------------------------------

  private async showTables(): Promise<void> {
    const names = await this.o.tables();
    await showTableDialog(this.doc, names, picked => this.fire(this.show(picked, true)));
  }

  /** Adds lists; a table that is already shown is just brought into view (and selected), or with `copy` shown again as a copy ("Customers_1"). */
  private async show(tables: string[], copy = false): Promise<void> {
    let last: ListBox | null = null;
    for (const t of tables) last = (await this.addTable(t, copy)) ?? last;
    this.render();
    if (last) {
      this.selectList(last.name);
      this.canvas.scrollLeft = Math.max(0, last.x - 12);
      this.canvas.scrollTop = Math.max(0, last.y - 12);
    }
  }

  private showDirect(): Promise<void> {
    return this.selectedList ? this.show(directTables(this.rels, this.selectedList)) : Promise.resolve();
  }

  private showAll(): Promise<void> {
    return this.show(allTables(this.rels));
  }

  private hide(table: string): void {
    this.model.hide(table);
    if (this.selectedList && same(this.selectedList, table)) this.selectedList = null;
    this.render();
  }

  private async clearLayout(): Promise<void> {
    const a = await messageBox98(this.doc, {
      prompt: 'Do you want to clear the layout? The tables are only removed from this window; no relationships are deleted.', title: APP, buttons: 4 + 32,
    });
    if (a !== vbYes) return;
    this.model.clear();
    this.selectedList = this.selectedLine = null;
    this.render();
  }

  async saveLayout(): Promise<void> {
    await this.api.saveLayout(this.model.toLayout());
    this.model.markSaved();
  }

  /** Closing with a changed layout asks first; the window closes once the answer is in. */
  private onClose(): boolean {
    if (this.closing || !this.model.dirty) return true;
    this.fire(this.askSaveThenClose());
    return false;
  }

  private async askSaveThenClose(): Promise<void> {
    const a = await messageBox98(this.doc, { prompt: `Do you want to save changes to the layout of '${TITLE}'?`, title: APP, buttons: 3 + 32 });
    if (a === vbCancel) return;
    if (a === vbYes) await this.saveLayout();
    else if (a !== vbNo) return;
    this.closing = true;
    this.win.close();
  }

  // -- context menus ---------------------------------------------------------------------------------------------------

  private menu(e: MouseEvent, items: PopupItem[]): void {
    e.preventDefault();
    e.stopPropagation();
    popupMenu(this.doc, e.clientX, e.clientY, items);
  }

  private onCanvasMenu(e: MouseEvent): void {
    this.menu(e, [
      { label: 'Show Table...', action: () => this.fire(this.showTables()) },
      { label: 'Show All', action: () => this.fire(this.showAll()) },
    ]);
  }

  private onListMenu(e: MouseEvent, table: string): void {
    this.selectList(table);
    this.menu(e, [
      { label: 'Hide Table', action: () => this.hide(table) },
      { label: 'Show Direct', action: () => this.fire(this.showDirect()) },
      { separator: true },
      { label: 'Table Design', action: () => this.o.openDesign(table) },
    ]);
  }

  private onLineMenu(e: MouseEvent, r: Relationship): void {
    this.selectLine(r.name);
    this.menu(e, [
      { label: 'Edit Relationship...', action: () => this.fire(this.editExisting(r)) },
      { label: 'Delete', action: () => this.fire(this.deleteRelationship(r.name)) },
    ]);
  }
}
