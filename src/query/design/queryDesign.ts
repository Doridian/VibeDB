// The Query Design window: field lists with join lines over the QBE grid (Design view), the SQL as text (SQL view), and
// the toolbar. It builds Jet SQL (designModel.ts) and hands it to the shell to run; it never touches SQLite itself.

import { createMdiWindow, type MdiWindow } from '@vb/ui98/mdiWindow';
import { createCombo, type Combo } from '@vb/ui98/combo';
import { h } from '@vb/ui98/dom';
import { inputBox98, messageBox98, vbCancel, vbNo, vbYes } from '@vb/ui98/dialogs';
import { popupMenu, type PopupItem } from '@vb/ui98/popup';
import { joinTypeDialog } from '../../relationships/relationshipDialogs';
import type { Relationship } from '../../schema/relationshipTypes';
import type { QueryApi, QuerySource, SourceField, QueryType } from '../queryTypes';
import { ICONS, iconUrl } from '../../shell/icons';
import { DesignCanvas } from './designCanvas';
import { DesignGrid } from './designGrid';
import { DesignModel, designToSql, sqlToDesign, type DesignData, type DesignJoin, type DesignKind } from './designModel';
import { propertiesDialog, showTableDialog, targetTableDialog } from './queryDesignDialogs';
import { QUERY_ICONS } from './queryDesignIcons';
import '../../relationships/relationships.css';
import './queryDesign.css';

const APP = 'VibeDB';

export interface QueryDesignOptions {
  mdiHost: HTMLElement;
  api: QueryApi;
  /** Relationships, for joining tables as they are added. */
  relationships(): Promise<Relationship[]>;
  /** The saved query to edit; null for a new one ("Query1"). */
  name: string | null;
  offset: number;
  /** Datasheet View / Run: the shell runs the SQL (parameter prompts, action-query confirmations, the datasheet). */
  run(sql: string, name: string | null): Promise<void>;
  onSaved(name: string): void;
  onError(e: unknown): void;
  /**
   * Query Builder mode (the `...` of a RecordSource or RowSource property): the window edits `sql` instead of a saved
   * query; Save and the close prompt hand the SQL back through `apply` and nothing is stored as a query.
   */
  builder?: { sql: string; apply(sql: string): void };
  /** The "Ask..." button (natural language to SQL): resolves with SQL to put into the window, or null. Absent: no button. */
  ask?(): Promise<string | null>;
}

export interface QueryDesign {
  win: MdiWindow;
  readonly dirty: boolean;
  save(): Promise<boolean>;
  /** Puts SQL into SQL view (never runs it); then shows the design when the SQL can be shown as one. Returns whether the design shows. */
  setSql(sql: string): Promise<boolean>;
}

export async function openQueryDesign(o: QueryDesignOptions): Promise<QueryDesign> {
  const v = new QueryDesignView(o);
  await v.load();
  return v;
}

const KIND_LABEL: Record<DesignKind | 'union', string> = {
  select: 'Select Query', crosstab: 'Crosstab Query', maketable: 'Make-Table Query', update: 'Update Query', append: 'Append Query',
  delete: 'Delete Query', union: 'Union Query',
};
const KIND_MENU: [DesignKind, string][] = [
  ['select', 'Select Query'], ['crosstab', 'Crosstab Query'], ['maketable', 'Make-Table Query...'], ['update', 'Update Query'],
  ['append', 'Append Query...'], ['delete', 'Delete Query'],
];
const TOP_ITEMS = ['All', '5', '25', '100', '5%', '25%'];

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const isDesign = (x: unknown): x is DesignData => {
  const d = x as DesignData | null;
  return !!d && typeof d.kind === 'string' && Array.isArray(d.tables) && Array.isArray(d.joins) && Array.isArray(d.columns);
};

type View = 'design' | 'sql';

class QueryDesignView implements QueryDesign {
  readonly win: MdiWindow;
  private readonly doc: Document;
  readonly model = new DesignModel();
  private name: string | null;
  private defaultName = 'Query1';
  private view: View = 'design';
  private sources: QuerySource[] = [];
  private readonly fieldCache = new Map<string, SourceField[]>();
  private readonly canvas: DesignCanvas;
  private readonly grid: DesignGrid;
  private readonly designPane: HTMLElement;
  private readonly upper: HTMLElement;
  private readonly sqlBox: HTMLTextAreaElement;
  private readonly top: Combo;
  private readonly totalsButton: HTMLButtonElement;
  /** The SQL text was edited (in SQL view) since it was last saved or read into the grid. */
  private sqlChanged = false;
  /** What SQL view showed when it was entered from the grid; null when the grid cannot show the query. */
  private generated: string | null = null;
  private closing = false;

  constructor(private readonly o: QueryDesignOptions) {
    this.doc = o.mdiHost.ownerDocument;
    this.name = o.name;
    this.win = createMdiWindow(o.mdiHost, {
      title: '', icon: iconUrl(QUERY_ICONS.window), x: 30 + o.offset, y: 30 + o.offset, width: 680, height: 460, resizable: true,
    });
    this.win.onClose = () => this.onClose();

    this.canvas = new DesignCanvas({
      model: this.model,
      fields: a => this.fieldsOfAlias(a),
      addToGrid: (alias, field, column) => this.addToGrid(alias, field, column),
      editJoin: j => this.fire(this.editJoin(j)),
      changed: () => this.afterChange(true),
    }, this.doc);
    this.grid = new DesignGrid({
      model: this.model,
      fieldChoices: () => this.fieldChoices(),
      fieldsOf: a => this.fieldsOfAlias(a).map(f => f.name),
      changed: structural => this.afterChange(structural),
    }, this.doc);

    this.top = createCombo({ items: TOP_ITEMS, value: 'All', editable: true, onChange: t => this.setTop(t) });
    this.totalsButton = this.button(QUERY_ICONS.totals, 'Totals', () => this.toggleTotals());
    const toolbar = h('div', { class: 'dbw-toolbar qd-toolbar' },
      this.button(QUERY_ICONS.design, 'View', e => this.viewMenu(e)),
      this.button(ICONS.save, 'Save', async () => { await this.save(); }),
      h('span', { class: 'dbw-sep' }),
      this.button(QUERY_ICONS.type, 'Query Type', e => this.typeMenu(e)),
      this.button(ICONS.run, 'Run', () => this.run()),
      this.button(QUERY_ICONS.showTable, 'Show Table', () => this.showTables()),
      this.totalsButton,
      h('span', { class: 'qd-top', title: 'Top Values' }, this.top.el),
      this.button(QUERY_ICONS.properties, 'Properties', () => this.properties()),
      ...(this.o.ask ? [h('span', { class: 'dbw-sep' }), this.button(QUERY_ICONS.ask, 'Ask...', () => this.askAi())] : []));

    this.upper = h('div', { class: 'qd-upper' }, this.canvas.el);
    const split = h('div', { class: 'qd-split' });
    split.addEventListener('mousedown', e => this.dragSplit(e));
    this.designPane = h('div', { class: 'qd-design' }, this.upper, split, h('div', { class: 'qd-lower' }, this.grid.el));
    this.sqlBox = h('textarea', { class: 'qd-sql', spellcheck: false, wrap: 'off' }) as HTMLTextAreaElement;
    this.sqlBox.addEventListener('input', () => { this.sqlChanged = true; this.syncTitle(); });
    this.win.body.classList.add('qd');
    this.win.body.append(toolbar, this.designPane, this.sqlBox);
  }

  get dirty(): boolean { return this.model.dirty || this.sqlChanged; }

  private fire(p: Promise<unknown>): void { p.catch(e => this.o.onError(e)); }

  private button(icon: string, title: string, run: (e: MouseEvent) => void | Promise<void>): HTMLButtonElement {
    const b = h('button', { class: 'dbw-tool', title, 'aria-label': title, type: 'button' }) as HTMLButtonElement;
    b.innerHTML = icon;
    b.addEventListener('click', e => this.fire(Promise.resolve(run(e))));
    return b;
  }

  /** "Ask...": the model's SQL goes into SQL view; the design shows when it parses. */
  private async askAi(): Promise<void> {
    const sql = await this.o.ask!();
    if (sql) await this.setSql(sql);
  }

  async setSql(sql: string): Promise<boolean> {
    this.sqlBox.value = sql;
    this.sqlChanged = true;
    this.generated = null;
    this.showView('sql');
    this.syncTitle();
    if (!sqlToDesign(sql)) return false;
    return this.enterDesign();
  }

  // -- loading ---------------------------------------------------------------------------------------------------------

  async load(): Promise<void> {
    this.sources = await this.o.api.sources();
    for (let n = 1; this.sources.some(s => same(s.name, `Query${n}`)); n++) this.defaultName = `Query${n + 1}`;
    const b = this.o.builder;
    const saved = b?.sql.trim() ? { name: '', sql: b.sql, design: undefined } : this.name ? await this.o.api.get(this.name) : null;
    if (this.name && !saved) throw new Error(`The query '${this.name}' does not exist.`);
    const design = !saved ? null : isDesign(saved.design) ? saved.design : sqlToDesign(saved.sql);
    if (saved && !design) {
      this.sqlBox.value = saved.sql;
      this.showView('sql');
      return;
    }
    if (design) this.model.data = design;
    this.showView('design');
    await this.loadFields();
    this.renderAll();
    this.model.markSaved();
    this.syncChrome();
    if (!saved) this.fire(this.showTables());
  }

  private async loadFields(): Promise<void> {
    for (const t of this.model.data.tables) {
      await this.ensureFields(t.source);
      this.model.sizeTable(t.alias, this.fieldCache.get(t.source.toLowerCase())?.length ?? 0);
    }
  }

  private async ensureFields(source: string): Promise<void> {
    if (this.fieldCache.has(source.toLowerCase())) return;
    this.fieldCache.set(source.toLowerCase(), await this.o.api.fields(source).catch(() => []));
  }

  private fieldsOfAlias(alias: string): SourceField[] {
    const t = this.model.table(alias);
    return (t && this.fieldCache.get(t.source.toLowerCase())) || [];
  }

  /** "Customers.*", "Customers.Name" ... of every list in the query, for the Field combos. */
  private fieldChoices(): string[] {
    return this.model.data.tables.flatMap(t => [`${t.alias}.*`, ...this.fieldsOfAlias(t.alias).map(f => `${t.alias}.${f.name}`)]);
  }

  // -- drawing and state -----------------------------------------------------------------------------------------------

  private renderAll(): void {
    this.canvas.render();
    this.grid.render();
  }

  /** A change inside the panes: the grid is rebuilt when its rows or columns changed. */
  private afterChange(structural: boolean): void {
    if (structural) this.grid.render();
    this.syncChrome();
  }

  private syncChrome(): void {
    const d = this.model.data;
    this.totalsButton.classList.toggle('qd-on', d.totals);
    this.totalsButton.setAttribute('aria-pressed', String(d.totals));
    this.top.setValue(d.top || 'All');
    this.syncTitle();
  }

  private syncTitle(): void {
    this.win.setTitle(this.o.builder ? 'Query Builder' : `${this.name ?? this.defaultName} : ${KIND_LABEL[this.kindNow()]}`);
  }

  private kindNow(): DesignKind | 'union' {
    if (this.view === 'design') return this.model.data.kind;
    try { return this.o.api.typeOf(this.sqlBox.value) as QueryType; } catch { return this.model.data.kind; }
  }

  // -- toolbar ---------------------------------------------------------------------------------------------------------

  private menuAt(e: MouseEvent, items: PopupItem[]): void {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    popupMenu(this.doc, r.left, r.bottom, items);
  }

  private viewMenu(e: MouseEvent): void {
    this.menuAt(e, [
      { label: 'Design View', checked: () => this.view === 'design', action: () => this.fire(this.switchView('design')) },
      { label: 'SQL View', checked: () => this.view === 'sql', action: () => this.fire(this.switchView('sql')) },
      { label: 'Datasheet View', action: () => this.fire(this.run()) },
    ]);
  }

  private typeMenu(e: MouseEvent): void {
    this.menuAt(e, KIND_MENU.map(([kind, label]) => ({
      label, checked: () => this.view === 'design' && this.model.data.kind === kind, action: () => this.fire(this.setKind(kind)),
    })));
  }

  private async setKind(kind: DesignKind): Promise<void> {
    if (!(await this.enterDesign())) return;
    let target: string | undefined;
    if (kind === 'maketable' || kind === 'append') {
      const tables = this.sources.filter(s => s.kind === 'table').map(s => s.name);
      const picked = await targetTableDialog(this.doc, kind, tables, this.model.data.target);
      if (!picked) return;
      target = picked;
    }
    this.model.setKind(kind, target);
    this.grid.render();
    this.syncChrome();
  }

  private async toggleTotals(): Promise<void> {
    if (!(await this.enterDesign())) return;
    this.model.setTotals(!this.model.data.totals);
    this.grid.render();
    this.syncChrome();
  }

  private setTop(text: string): void {
    if (!this.model.setTop(text)) this.top.setValue(this.model.data.top || 'All');
    this.syncChrome();
  }

  private async properties(): Promise<void> {
    if (!(await this.enterDesign())) return;
    const r = await propertiesDialog(this.doc, { unique: this.model.data.unique, top: this.model.data.top });
    if (!r) return;
    this.model.setUnique(r.unique);
    this.setTop(r.top);
  }

  // -- tables, joins, grid ---------------------------------------------------------------------------------------------

  private async showTables(): Promise<void> {
    if (!(await this.enterDesign())) return;
    this.sources = await this.o.api.sources();
    await showTableDialog(this.doc, this.sources, names => this.fire(this.addTables(names)));
  }

  private async addTables(names: string[]): Promise<void> {
    const rels = await this.o.relationships().catch(e => { this.o.onError(e); return [] as Relationship[]; });
    for (const source of names) {
      await this.ensureFields(source);
      const t = this.model.addTable(source, this.fieldCache.get(source.toLowerCase())!.length);
      this.model.autoJoin(rels, t);
    }
    this.renderAll();
    this.syncChrome();
  }

  private addToGrid(alias: string, field: string, column: number | undefined): void {
    this.model.addField(alias, field, column);
    this.grid.render();
    this.syncChrome();
  }

  private async editJoin(join: DesignJoin): Promise<void> {
    const type = await joinTypeDialog(this.doc, join.left, join.right, join.type);
    if (!type) return;
    this.model.setJoinType(join, type);
    this.canvas.render();
    this.syncChrome();
  }

  private dragSplit(e: MouseEvent): void {
    e.preventDefault();
    const y0 = e.clientY, h0 = this.upper.offsetHeight;
    const move = (ev: MouseEvent) => { this.upper.style.flex = `0 0 ${Math.max(40, h0 + ev.clientY - y0)}px`; };
    const up = () => { this.doc.removeEventListener('mousemove', move, true); this.doc.removeEventListener('mouseup', up, true); };
    this.doc.addEventListener('mousemove', move, true);
    this.doc.addEventListener('mouseup', up, true);
  }

  // -- views -----------------------------------------------------------------------------------------------------------

  private showView(view: View): void {
    this.view = view;
    this.designPane.style.display = view === 'design' ? '' : 'none';
    this.sqlBox.style.display = view === 'sql' ? '' : 'none';
    this.syncChrome();
  }

  private async switchView(to: View): Promise<void> {
    if (to === this.view) return;
    if (to === 'design') {
      if (!(await this.enterDesign())) return;
    } else {
      this.generated = designToSql(this.model.data);
      this.sqlBox.value = this.generated;
      this.showView('sql');
    }
  }

  /** Makes sure the grid is showing: from SQL view it reads the text (or says it cannot). Returns false when it stays in SQL view. */
  private async enterDesign(): Promise<boolean> {
    if (this.view === 'design') return true;
    if (this.sqlBox.value !== this.generated) {
      const parsed = sqlToDesign(this.sqlBox.value);
      if (!parsed) {
        await messageBox98(this.doc, { prompt: 'This query cannot be represented in Design view. It stays in SQL view.', title: APP, buttons: 48 });
        return false;
      }
      this.model.replace(parsed);
      this.sqlChanged = false;
      await this.loadFields();
      this.renderAll();
    }
    this.showView('design');
    return true;
  }

  // -- run and save ----------------------------------------------------------------------------------------------------

  private currentSql(): string {
    return this.view === 'sql' ? this.sqlBox.value : designToSql(this.model.data);
  }

  private async run(): Promise<void> {
    const sql = this.currentSql();
    if (!sql.trim()) {
      await messageBox98(this.doc, { prompt: 'The query is not complete: it needs at least one field.', title: APP, buttons: 48 });
      return;
    }
    await this.o.run(sql, this.name);
  }

  async save(): Promise<boolean> {
    try {
      return await this.saveQuery();
    } catch (e) {
      this.o.onError(e);
      return false;
    }
  }

  private async saveQuery(): Promise<boolean> {
    const sql = this.currentSql();
    if (!sql.trim()) {
      await messageBox98(this.doc, { prompt: 'The query is not complete: it needs at least one field.', title: APP, buttons: 48 });
      return false;
    }
    if (this.o.builder) {
      this.o.builder.apply(sql);
      this.model.markSaved();
      this.sqlChanged = false;
      this.syncChrome();
      return true;
    }
    const name = this.name ?? (await this.askName());
    if (!name) return false;
    const problem = await this.o.api.check(sql);
    if (problem) {
      await messageBox98(this.doc, { prompt: problem, title: APP, buttons: 48 });
      return false;
    }
    const data = this.view === 'sql' ? sqlToDesign(sql) : this.model.data;
    await this.o.api.save({ name, sql, design: data ? JSON.parse(JSON.stringify(data)) : undefined }, this.name ?? undefined);
    this.name = name;
    this.model.markSaved();
    this.sqlChanged = false;
    this.syncChrome();
    this.o.onSaved(name);
    return true;
  }

  /** Asks for the name of a new query until it is one that is free (or cancelled: ''). */
  private async askName(): Promise<string> {
    let proposal = this.defaultName;
    for (;;) {
      const name = (await inputBox98(this.doc, { prompt: 'Query Name:', title: 'Save As', defaultText: proposal })).trim();
      if (!name) return '';
      if (!this.sources.some(s => same(s.name, name)) && !(await this.o.api.sources()).some(s => same(s.name, name))) return name;
      await messageBox98(this.doc, { prompt: `'${name}' is already the name of a table or query. Enter another name.`, title: APP, buttons: 48 });
      proposal = name;
    }
  }

  // -- closing ---------------------------------------------------------------------------------------------------------

  private onClose(): boolean {
    if (this.closing || !this.dirty) return true;
    this.fire(this.askSaveThenClose());
    return false;
  }

  private async askSaveThenClose(): Promise<void> {
    const a = await messageBox98(this.doc, {
      prompt: this.o.builder
        ? 'Do you want to save the changes made to the SQL statement and update the property?'
        : `Do you want to save changes to the design of query '${this.name ?? this.defaultName}'?`,
      title: APP, buttons: 3 + 32,
    });
    if (a === vbCancel) return;
    if (a === vbYes && !(await this.save())) return;
    if (a !== vbYes && a !== vbNo) return;
    this.closing = true;
    this.win.close();
  }
}
