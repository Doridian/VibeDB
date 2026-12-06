// A form open in Form view: its records (RecordSource cursor with Filter / OrderBy / subform link), the record buffer and
// saving, the controls drawn by VibeBasic's renderer, the record selector and navigation bar, calculated controls,
// subforms, and the classic event order (Open, Load, Resize, Activate, Current; BeforeUpdate / AfterUpdate per control
// and per record; BeforeInsert, AfterInsert; Delete, BeforeDelConfirm, AfterDelConfirm; Unload, Deactivate, Close).
//
// Continuous forms repeat the detail section per record. Only the current record has live controls (so `Me!Ctl` is the
// current record's); the other rows are drawn display-only from the same definitions and become current on a click.
// Datasheet view shows the record source in the datasheet grid.

import { createMdiWindow, type MdiWindow } from '@vb/ui98/mdiWindow';
import { h } from '@vb/ui98/dom';
import { renderControl, type ControlView } from '@vb/controls/render';
import { vbColorToCss } from '@vb/model/colors';
import type { ControlDef, PropValue } from '@vb/model/types';
import type { VBObject } from '@vb/lang/host';
import { formatValue } from '@vb/lang/builtins/format';
import { Empty, Null, VBRef, toBool, toNumber, toStr, type VBValue } from '@vb/lang/values';
import { toDb, toVB } from '@vb/run/data/dbValues';
import type { DbValue } from '../../backend/vdbApi';
import type { DatasheetData } from '../../datasheet/datasheetData';
import { DatasheetGrid } from '../../datasheet/grid';
import { loadLookup, lookupRow, lookupText, type LookupList } from '../../datasheet/lookup';
import type { VdbFile } from '../../db/vdbFile';
import type { QueryStore } from '../../query/queryStore';
import { defaultFor, displayText, editText, kindOf, parseInput, validateField, validateRecord, vbValueOf } from '../../schema/fieldValues';
import type { SchemaStore } from '../../schema/schemaStore';
import type { FieldDef } from '../../schema/types';
import { ICONS, iconUrl } from '../../shell/icons';
import {
  boundField, calculatedExpr, formModuleName, prop, section, SECTION_ORDER, type FormControl, type FormDef, type FormPropValue,
  type FormProps, type SectionKind,
} from '../formModel';
import { aggregateSql } from './calc';
import { applyScope, openRecordSource, splitFields } from './formRecords';
import type { CalcInfo, PreparedModule } from './formModule';
import { ControlObj, FormObject } from './formObjects';
const TAB_STRIP = 330;   // twips: the tab headers of a Tab Control (as in Form Design)
import { toVbControl } from './toVb';
import './formRuntime.css';

const lc = (s: string) => s.toLowerCase();
const px = (twips: number) => Math.round(twips / 15);
const SELECTOR_W = 16;

/** What a running form needs from the program and the database. */
export interface FormEnv {
  vdb: VdbFile;
  schema: SchemaStore;
  queries: QueryStore;
  mdiHost: HTMLElement;
  /** Runs `proc` of the form's module for this form (Me is `rt`); resolves when it returned. */
  fire(rt: FormRuntime, proc: string, args: VBRef[]): Promise<void>;
  hasProc(rt: FormRuntime, proc: string): boolean;
  /** Calls a Public Function of the form's module (calculated controls). */
  call(rt: FormRuntime, fn: string): Promise<VBValue>;
  msgBox(prompt: string, buttons: number, title: string): Promise<number>;
  /** A DAO Recordset over SQLite SQL (Me.RecordsetClone). */
  openRecordset(sql: string): Promise<VBObject>;
  loadForm(name: string): Promise<FormDef | null>;
  /** The module as the running program compiled it (calculated controls), when it is part of the program. */
  prepared(formName: string): PreparedModule | undefined;
  /** A form (or subform) instance was made. */
  opened?(rt: FormRuntime): void;
  closed(rt: FormRuntime): void;
  error(e: unknown): void;
  /** Cascade offset for a new window. */
  offset(): number;
  /** The form's window became the active one. */
  activated?(rt: FormRuntime): void;
  /** DoCmd.SetWarnings: false silences the confirmations. */
  warnings(): boolean;
}

export interface OpenFormOptions {
  view?: 'single' | 'continuous' | 'datasheet';
  /** A WHERE condition (Jet SQL) on top of the form's Filter (DoCmd.OpenForm's WhereCondition). */
  where?: string;
  dataMode?: 'add' | 'edit' | 'readOnly';
  /** DoCmd.OpenForm's WindowMode: hidden opens it invisible; dialog is modal (the caller waits until it is closed or hidden). */
  windowMode?: 'normal' | 'hidden' | 'icon' | 'dialog';
  /** Me.OpenArgs. */
  openArgs?: VBValue;
}

type Pending = { text: string } | { value: DbValue } | null;

export interface Ctl {
  c: FormControl;
  name: string;
  field: FieldDef | null;
  fieldName: string | null;
  calc: CalcInfo | null;
  /** A calculated control's value, or an unbound control's. */
  value: VBValue;
  pending: Pending;
  /** Run-time changes of properties (Visible, Enabled, Locked, Caption ...). */
  over: Record<string, FormPropValue>;
  view: ControlView | null;
  vb: ControlDef | null;
  list: LookupList | null;
  obj: ControlObj;
  /** The option group a control sits in. */
  group: Ctl | null;
}

export class FormRuntime {
  readonly obj: FormObject;
  readonly props: FormProps;
  readonly moduleName: string;
  /** The companion module with the calculated controls' functions. */
  readonly calcModuleName: string;
  data: DatasheetData | null = null;
  cur = 0;
  dirty = false;
  /** Changed fields of the current record (by field name). */
  private buffer: Record<string, DbValue> = {};
  /** The new record's starting values (defaults, link fields). */
  private newValues: Record<string, DbValue> | null = null;
  private ctls: Ctl[] = [];
  private byName = new Map<string, Ctl>();
  activeCtl: Ctl | null = null;
  caption: string;
  private aggregates = new Map<number, VBValue>();
  private children = new Map<string, FormRuntime>();
  win: MdiWindow | null = null;
  private root!: HTMLElement;
  private sectionEls = new Map<SectionKind, HTMLElement>();
  private body!: HTMLElement;
  private rowsEl: HTMLElement | null = null;
  private liveRow!: HTMLElement;
  private nav: { el: HTMLElement; update(): void } | null = null;
  private selectorEl: HTMLElement | null = null;
  private grid: DatasheetGrid | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private silent = 0;
  private depth = 0;
  private closed = false;
  private view: 'single' | 'continuous' | 'datasheet';
  private extraWhere: string | null = null;
  private clone: VBObject | null = null;
  /** Fired events, in order (tests read the trace). */
  readonly trace: string[] = [];
  /** Me.OpenArgs. */
  readonly openArgs: VBValue;
  private shown = true;
  private veil: HTMLElement | null = null;
  /** Called when the form is hidden or closed (an acDialog caller waits for that). */
  private hideWaiters: (() => void)[] = [];

  constructor(readonly name: string, readonly def: FormDef, readonly env: FormEnv, readonly parent: FormRuntime | null = null,
    private readonly host: { ctl: Ctl } | null = null, private readonly opts: OpenFormOptions = {}) {
    this.props = { ...def.props, events: { ...def.props.events } };
    this.moduleName = formModuleName(name);
    this.calcModuleName = env.prepared(name)?.calcName ?? '';
    this.caption = this.props.Caption || name;
    this.view = opts.view ?? this.props.DefaultView;
    if (opts.dataMode === 'add') this.props.DataEntry = true;
    if (opts.dataMode === 'readOnly') { this.props.AllowEdits = this.props.AllowAdditions = this.props.AllowDeletions = false; }
    this.extraWhere = opts.where ?? null;
    this.openArgs = opts.openArgs ?? Null;
    this.obj = new FormObject(this);
    env.opened?.(this);
    const prepared = env.prepared(name);
    for (const c of def.controls) {
      if (c.type === 'Page' || c.type === 'PageBreak') continue;
      const ctl: Ctl = {
        c, name: c.name, field: null, fieldName: boundField(c), calc: calculatedExpr(c) !== null ? prepared?.calcs.get(c.id) ?? { fn: null, aggregates: [] } : null,
        value: Null, pending: null, over: {}, view: null, vb: null, list: null, obj: null as unknown as ControlObj, group: null,
      };
      ctl.obj = new ControlObj(this, ctl);
      if (c.type === 'TabControl') ctl.value = 0;
      this.ctls.push(ctl);
      this.byName.set(lc(c.name), ctl);
    }
    for (const ctl of this.ctls) {
      const p = ctl.c.parentId ? this.ctls.find(x => x.c.id === ctl.c.parentId) : undefined;
      if (p?.c.type === 'OptionGroup') ctl.group = p;
    }
  }

  // -- events --------------------------------------------------------------------------------------------------------

  /** Runs one step after the ones before it (user actions and their events never interleave). */
  private run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.depth > 0) return fn();   // called from an event procedure of a step that is running
    const exec = async () => { this.depth++; try { return await fn(); } finally { this.depth--; } };
    const p = this.queue.then(exec, exec);
    this.queue = p.catch(e => this.env.error(e));
    return p;
  }

  /** The events whose procedures run now, innermost last; `cancel` is the Cancel argument of a cancellable one. */
  private running: { cancel: VBRef | null }[] = [];

  private async fire(obj: string, event: string, ...args: VBValue[]): Promise<VBRef[]> {
    return this.fireOne(false, obj, event, args);
  }
  private async fireOne(cancellable: boolean, obj: string, event: string, args: VBValue[]): Promise<VBRef[]> {
    const refs = args.map(a => new VBRef(a));
    const proc = `${obj}_${event}`;
    this.trace.push(proc);
    if (!this.closed && this.env.hasProc(this, proc)) {
      this.running.push({ cancel: cancellable ? refs[0] : null });
      try { await this.env.fire(this, proc, refs); } finally { this.running.pop(); }
    }
    return refs;
  }
  private async fireCancel(obj: string, event: string, ...more: VBValue[]): Promise<boolean> {
    const [cancel] = await this.fireOne(true, obj, event, [0, ...more]);
    return toBool(cancel.value);
  }

  /** DoCmd.CancelEvent: cancels the cancellable event whose procedure runs (false when there is none). */
  cancelEvent(): boolean {
    const e = this.running[this.running.length - 1];
    if (!e?.cancel) return false;
    e.cancel.value = true;
    return true;
  }

  // -- opening -------------------------------------------------------------------------------------------------------

  /** Open (Cancel) → records → Load → Resize → Activate → Current. False when Form_Open cancelled. */
  async open(container?: HTMLElement): Promise<boolean> {
    if (await this.fireCancel('Form', 'Open')) { this.closed = true; return false; }
    await this.loadRecords();
    await this.loadLists();
    this.build(container);
    await this.openSubforms();
    await this.fire('Form', 'Load');
    await this.fire('Form', 'Resize');
    if (!this.parent) await this.fire('Form', 'Activate');
    await this.enterRecord(this.props.DataEntry ? this.newRow : 0, true);
    if (!this.parent) this.focusFirst();
    return true;
  }

  private async loadRecords(): Promise<void> {
    const src = this.props.RecordSource.trim();
    this.data = src ? await openRecordSource(this.env.vdb, this.env.schema, this.env.queries, src) : null;
    for (const ctl of this.ctls) {
      ctl.field = ctl.fieldName && this.data ? this.data.fields.find(f => lc(f.name) === lc(ctl.fieldName!)) ?? null : null;
    }
    await this.applyScope(true);
  }

  private linkValues(): { field: string; value: DbValue }[] | undefined {
    const ctl = this.host?.ctl, p = this.parent;
    if (!ctl || !p) return undefined;
    const child = splitFields(p.ctlProp(ctl, 'LinkChildFields'));
    const master = splitFields(p.ctlProp(ctl, 'LinkMasterFields'));
    if (!child.length || child.length !== master.length) return undefined;
    return child.map((field, i) => ({ field, value: p.isNewRecord && !p.dirty ? null : p.masterValue(master[i]) }));
  }

  /** A master field's value: a control of that name, else a field of the record. */
  masterValue(name: string): DbValue {
    const c = this.ctl(name);
    if (c?.field) return this.dbValueOf(c);
    if (c) return toDbLoose(this.ctlValue(c));
    return this.recordValue(name);
  }

  private async applyScope(requery: boolean): Promise<void> {
    if (!this.data) return;
    const filters = [this.props.FilterOn ? this.props.Filter : '', this.extraWhere ?? ''].filter(s => s.trim()).map(s => `(${s})`);
    applyScope(this.data, {
      filter: filters.join(' AND '), orderBy: this.props.OrderByOn ? this.props.OrderBy : '', link: this.linkValues(),
    });
    if (requery) await this.data.requery();
  }

  private async loadLists(): Promise<void> {
    for (const ctl of this.ctls) if (ctl.c.type === 'ComboBox' || ctl.c.type === 'ListBox') await this.loadList(ctl);
  }

  private async loadList(ctl: Ctl): Promise<void> {
    const type = String(this.ctlProp(ctl, 'RowSourceType') ?? 'Table/Query');
    let src = String(this.ctlProp(ctl, 'RowSource') ?? '').trim();
    if (!src) { ctl.list = null; return; }
    if (type !== 'Value List' && /^select\b/i.test(src)) {
      try { src = (await this.env.queries.prepare(src)).translation.sql; } catch { /* the list stays empty */ }
    }
    const fake = {
      name: ctl.name, type: 'text', lookup: {
        displayControl: 'combobox', rowSourceType: type === 'Value List' ? 'values' : 'table', rowSource: src,
        columnCount: Number(this.ctlProp(ctl, 'ColumnCount')) || 1, columnWidths: String(this.ctlProp(ctl, 'ColumnWidths') ?? ''),
        boundColumn: Number(this.ctlProp(ctl, 'BoundColumn')) || 1, limitToList: !!this.ctlProp(ctl, 'LimitToList'),
      },
    } as unknown as FieldDef;
    ctl.list = await loadLookup(this.env.vdb, fake);
    const items = (ctl.list?.rows ?? []).map(r => cellText(r[ctl.list!.shown]));
    ctl.view?.update({ List: items });
  }

  private async openSubforms(): Promise<void> {
    for (const ctl of this.ctls) if (ctl.c.type === 'Subform') await this.openSubform(ctl);
  }

  private async openSubform(ctl: Ctl): Promise<void> {
    const src = String(this.ctlProp(ctl, 'SourceObject') ?? '').trim();
    const host = ctl.view?.childHost ?? ctl.view?.el;
    if (!src || !host) return;
    host.replaceChildren();
    const formName = src.replace(/^form\./i, '');
    let def = await this.env.loadForm(formName);
    if (!def) {
      // a table or query: a datasheet of it
      const { newForm } = await import('../formModel');
      def = newForm();
      def.props.RecordSource = src.replace(/^(table|query)\./i, '');
      def.props.DefaultView = 'datasheet';
    }
    const child = new FormRuntime(formName, def, this.env, this, { ctl });
    this.children.set(ctl.c.id, child);
    await child.open(host);
  }

  // -- the window ----------------------------------------------------------------------------------------------------

  get newRow(): number { return this.data?.count ?? 0; }
  get canAdd(): boolean { return !!this.data && !this.data.readOnly && this.props.AllowAdditions; }
  get isNewRecord(): boolean { return !!this.data && this.cur >= this.data.count; }
  private get rowCount(): number { return this.data ? this.data.count + (this.canAdd ? 1 : 0) : 1; }
  private get editable(): boolean {
    if (!this.data) return true;
    if (this.data.readOnly) return false;
    return this.isNewRecord ? this.props.AllowAdditions : this.props.AllowEdits;
  }

  private build(container?: HTMLElement): void {
    const doc = this.env.mdiHost.ownerDocument;
    const width = px(this.props.Width) + (this.props.RecordSelectors && this.view !== 'datasheet' ? SELECTOR_W : 0);
    const visibleSections = SECTION_ORDER.filter(k => section(this.def, k).enabled && section(this.def, k).visible && (k === 'formHeader' || k === 'detail' || k === 'formFooter'));
    const height = visibleSections.reduce((n, k) => n + px(section(this.def, k).height) * (k === 'detail' && this.view === 'continuous' ? 10 : 1), 0);
    this.root = h('div', { class: 'vfr' });
    if (container) {
      container.append(this.root);
      this.root.classList.add('vfr-sub');
    } else {
      const off = this.env.offset();
      // AutoResize: the window fits the form; without it the window has a default size
      const fitW = Math.max(220, Math.min(width + 24, 900));
      const fitH = Math.max(120, Math.min(height + (this.props.NavigationButtons ? 22 : 0) + 34, 640));
      const [winW, winH] = this.props.AutoResize === false ? [Math.max(fitW, 480), Math.max(fitH, 320)] : [fitW, fitH];
      const host = this.env.mdiHost;
      let x = 30 + off * 22, y = 30 + off * 22;
      if (this.props.AutoCenter && host.clientWidth > 0 && host.clientHeight > 0) {
        x = Math.max(0, Math.round((host.clientWidth - winW) / 2));
        y = Math.max(0, Math.round((host.clientHeight - winH) / 2));
      }
      this.win = createMdiWindow(this.env.mdiHost, {
        title: this.caption, icon: iconUrl(ICONS.form), x, y, width: winW, height: winH, resizable: this.props.BorderStyle === 'sizable',
      });
      this.chrome();
      this.win.body.classList.add('vfr-body');
      this.win.body.append(this.root);
      this.win.onClose = () => this.requestClose();
      this.win.el.addEventListener('mdiactivate', () => {
        if (this.closed) return;
        this.env.activated?.(this);
        void this.run(() => this.fire('Form', 'Activate'));
      });
      this.env.activated?.(this);
      const mode = this.opts.windowMode;
      if (this.isModal) {
        // modal (acDialog or the Modal property): a veil over the other windows of the MDI area until the form is closed or hidden
        this.veil = h('div', { class: 'vfr-veil' });
        this.env.mdiHost.append(this.veil);
        this.win.el.classList.add('vfr-dialog');
      } else if (this.props.PopUp) this.win.el.classList.add('vfr-popup');   // stays above the other windows
      if (mode === 'hidden') this.setVisible(false);
    }
    if (this.view === 'datasheet') { this.buildDatasheet(); return; }
    const head = section(this.def, 'formHeader'), foot = section(this.def, 'formFooter');
    const top = head.enabled && head.visible ? this.sectionEl('formHeader') : null;
    this.body = h('div', { class: 'vfr-scroll' });
    const detail = section(this.def, 'detail');
    if (this.view === 'continuous') {
      this.rowsEl = h('div', { class: 'vfr-rows' });
      this.body.append(this.rowsEl);
      this.body.addEventListener('scroll', () => this.renderRows());
      this.liveRow = this.rowEl(-1, true);
    } else {
      this.liveRow = this.rowEl(-1, true);
      this.body.append(this.liveRow);
    }
    this.root.append(...(top ? [top] : []), this.body);
    if (foot.enabled && foot.visible) this.root.append(this.sectionEl('formFooter'));
    if (this.props.NavigationButtons) { this.nav = this.navBar(doc); this.root.append(this.nav.el); }
    void detail;
    this.root.addEventListener('keydown', e => this.onKey(e));
  }

  /** A header or footer section (record selector strip on the left). */
  private sectionEl(kind: SectionKind): HTMLElement {
    const s = section(this.def, kind);
    const el = h('div', { class: `vfr-section vfr-${kind}` });
    el.style.height = `${px(s.height)}px`;
    el.style.background = vbColorToCss(s.backColor);
    const surface = h('div', { class: 'vfr-surface' });
    surface.style.width = `${px(this.props.Width)}px`;
    surface.style.height = `${px(s.height)}px`;
    if (this.props.RecordSelectors) el.append(h('div', { class: 'vfr-selector vfr-selector-blank' }));
    el.append(surface);
    this.sectionEls.set(kind, surface);
    for (const ctl of this.ctlsIn(kind)) this.mountLive(ctl, surface);
    return el;
  }

  /** A detail row: the live one (row -1) or a display-only copy for record `row`. */
  private rowEl(row: number, live: boolean): HTMLElement {
    const s = section(this.def, 'detail');
    const el = h('div', { class: 'vfr-section vfr-detail' + (live ? ' vfr-live' : '') });
    el.style.height = `${px(s.height)}px`;
    el.style.background = vbColorToCss(s.backColor);
    const surface = h('div', { class: 'vfr-surface' });
    surface.style.width = `${px(this.props.Width)}px`;
    surface.style.height = `${px(s.height)}px`;
    if (this.props.RecordSelectors) {
      const sel = h('div', { class: 'vfr-selector' });
      if (live) this.selectorEl = sel;
      sel.addEventListener('mousedown', e => { e.preventDefault(); void this.selectRecord(row, live); });
      el.append(sel);
    }
    el.append(surface);
    if (live) { this.sectionEls.set('detail', surface); for (const ctl of this.ctlsIn('detail')) this.mountLive(ctl, surface); }
    else this.mountStatic(row, surface, el);
    return el;
  }

  /** The pages of a Tab Control in PageIndex order. */
  pagesOf(tab: FormControl): FormControl[] {
    return this.def.controls.filter(p => p.type === 'Page' && p.parentId === tab.id)
      .sort((a, b) => Number(a.props['PageIndex'] ?? 0) - Number(b.props['PageIndex'] ?? 0));
  }

  /** What VibeBasic's parent of a control is: an option group's frame or a tab control (one of its pages, `tab`). */
  private vbParent(ctl: Ctl): { dx: number; dy: number; parentId: string | null; tab?: number } {
    const p = ctl.c.parentId ? this.def.controls.find(x => x.id === ctl.c.parentId) : undefined;
    if (p?.type === 'OptionGroup') return { dx: p.left, dy: p.top, parentId: p.id };
    if (p?.type === 'Page') {
      const tab = this.def.controls.find(x => x.id === p.parentId);
      if (tab?.type === 'TabControl') return { dx: tab.left, dy: tab.top, parentId: tab.id, tab: Math.max(0, this.pagesOf(tab).indexOf(p)) };
    }
    return { dx: 0, dy: 0, parentId: null };
  }

  /** How deep a control is nested (containers are mounted before what they hold). */
  private depthOf(c: FormControl): number {
    let n = 0;
    for (let p = c.parentId; p && n < 20; n++) p = this.def.controls.find(x => x.id === p)?.parentId ?? null;
    return n;
  }
  private ctlsIn(kind: SectionKind): Ctl[] {
    return this.ctls.filter(c => c.c.section === kind).sort((a, b) => this.depthOf(a.c) - this.depthOf(b.c));
  }

  /** The properties of a Tab Control's view: its pages as tabs. */
  private tabProps(ctl: Ctl): Record<string, PropValue> {
    const pages = this.pagesOf(ctl.c);
    const cap = (p: FormControl) => String(this.pageProp(p, 'Caption') ?? p.name);
    const flags = (n: string) => pages.map(p => (this.pageProp(p, n) === false ? '0' : '1'));
    const cur = Math.min(Math.max(0, Number(ctl.value) || 0), Math.max(0, pages.length - 1));
    return {
      Tabs: Math.max(1, pages.length), TabCaption: pages.length ? pages.map(cap) : ['Page'], Caption: pages.length ? cap(pages[cur]) : 'Page', Tab: cur,
      TabsPerRow: 99, Style: 1, TabHeight: TAB_STRIP, TabVisible: flags('Visible'), TabEnabled: flags('Enabled'),
    };
  }

  private pageOver = new Map<string, Record<string, FormPropValue>>();
  pageProp(p: FormControl, name: string): FormPropValue | undefined {
    const o = this.pageOver.get(p.id);
    if (o && name in o) return o[name];
    return prop(p, name);
  }
  setPageProp(tab: Ctl, p: FormControl, name: string, v: FormPropValue): void {
    this.pageOver.set(p.id, { ...this.pageOver.get(p.id), [name]: v });
    tab.view?.update(this.tabProps(tab) as never);
  }

  /** Is the control on a Tab Control page that is not the selected one? */
  onHiddenPage(ctl: Ctl): boolean {
    for (let c: FormControl | undefined = ctl.c; c?.parentId;) {
      const parent: FormControl | undefined = this.def.controls.find(x => x.id === c!.parentId);
      if (parent?.type === 'Page') {
        const tab = this.ctls.find(x => x.c.id === parent.parentId);
        const n = tab ? this.pagesOf(tab.c).length : 0;
        if (tab && this.pagesOf(tab.c).indexOf(parent) !== Math.min(Number(tab.value) || 0, Math.max(0, n - 1))) return true;
      }
      c = parent;
    }
    return false;
  }

  /** Selects page `i` of a Tab Control (a click, or Value / Pages from code): Change fires when it moved. */
  async selectPage(tab: Ctl, i: number): Promise<void> {
    const n = this.pagesOf(tab.c).length;
    if (!Number.isInteger(i) || i < 0 || i >= Math.max(1, n)) throw new Error('2113|The value you entered isn\'t valid for this field.');
    if (Number(tab.value) === i) { tab.view?.update(this.tabProps(tab) as never); return; }
    tab.value = i;
    tab.view?.update(this.tabProps(tab) as never);
    this.refreshAll();
    await this.run(() => this.fire(tab.name, 'Change'));
  }

  private mountLive(ctl: Ctl, surface: HTMLElement): void {
    const { dx, dy, parentId, tab } = this.vbParent(ctl);
    const vb = toVbControl(ctl.c, dx, dy, parentId, ctl.c.type === 'TabControl' ? this.tabProps(ctl) : {});
    if (!vb) return;
    if (tab !== undefined) vb.tab = tab;
    ctl.vb = vb;
    const view = renderControl(vb, 'run', ref => ref.asset);
    ctl.view = view;
    view.el.style.position = 'absolute';
    const parentView = parentId ? this.ctls.find(x => x.c.id === parentId)?.view : null;
    (parentView?.childHostFor?.(vb) ?? parentView?.childHost ?? surface).append(view.el);
    this.wire(ctl, view);
  }

  /** Display-only copies of the detail controls with record `row`'s values. */
  private mountStatic(row: number, surface: HTMLElement, rowEl: HTMLElement): void {
    const values = this.data?.row(row);
    const views = new Map<string, ControlView>();
    for (const ctl of this.ctlsIn('detail')) {
      const { dx, dy, parentId, tab } = this.vbParent(ctl);
      const vb = toVbControl(ctl.c, dx, dy, parentId, { ...this.displayProps(ctl, values ? this.rowValue(ctl, row, values) : null, false), ...(ctl.c.type === 'TabControl' ? this.tabProps(ctl) : {}) });
      if (!vb) continue;
      if (tab !== undefined) vb.tab = tab;
      const v = renderControl(vb, 'run', ref => ref.asset);
      v.el.style.position = 'absolute';
      if (v.inputEl) v.inputEl.tabIndex = -1;
      const pv = parentId ? views.get(parentId) : null;
      (pv?.childHostFor?.(vb) ?? pv?.childHost ?? surface).append(v.el);
      views.set(ctl.c.id, v);
      if (ctl.calc?.fn && values && ctl.c.type === 'TextBox') void this.calcForRow(ctl, values).then(val => v.update({ Text: this.textOf(ctl, val, false) }));
    }
    rowEl.addEventListener('mousedown', e => {
      if ((e.target as Element).closest('.vfr-selector')) return;
      e.preventDefault();
      const id = (e.target as Element).closest<HTMLElement>('[data-control-id]')?.dataset.controlId;
      void this.goTo(row).then(ok => { if (ok && id) this.ctls.find(x => x.c.id === id)?.view?.inputEl?.focus(); });
    });
  }

  private rowValue(ctl: Ctl, _row: number, values: DbValue[]): VBValue {
    if (ctl.field && this.data) {
      const i = this.data.fields.indexOf(ctl.field);
      return i >= 0 ? vbOf(ctl.field, values[i]) : Null;
    }
    if (ctl.calc) return '';
    return ctl.value;
  }

  /** Continuous form: the rows around the scroll position (the current one live). */
  private renderRows(): void {
    if (!this.rowsEl) return;
    const rh = px(section(this.def, 'detail').height);
    const n = this.rowCount;
    this.rowsEl.style.height = `${n * rh}px`;
    const first = Math.max(0, Math.floor(this.body.scrollTop / rh) - 1);
    const last = Math.min(n, Math.ceil((this.body.scrollTop + (this.body.clientHeight || 400)) / rh) + 1);
    void this.data?.load(first, last).then(() => {
      if (!this.rowsEl) return;
      for (const el of [...this.rowsEl.children]) if (el !== this.liveRow) el.remove();
      for (let i = first; i < last; i++) {
        const el = i === this.cur ? this.liveRow : this.rowEl(i, false);
        el.style.position = 'absolute';
        el.style.top = `${i * rh}px`;
        el.style.left = '0';
        el.style.right = '0';
        if (el !== this.liveRow || !el.parentElement) this.rowsEl.append(el);
        if (i >= (this.data?.count ?? 0) && el !== this.liveRow) el.classList.add('vfr-newrow');
      }
      if (this.cur < first || this.cur >= last) this.liveRow.remove();
    });
  }

  private scrollToCurrent(): void {
    if (!this.rowsEl) return;
    const rh = px(section(this.def, 'detail').height);
    const top = this.cur * rh;
    if (top < this.body.scrollTop) this.body.scrollTop = top;
    else if (top + rh > this.body.scrollTop + this.body.clientHeight) this.body.scrollTop = top + rh - this.body.clientHeight;
  }

  private buildDatasheet(): void {
    const data = this.data;
    if (!data) { this.root.append(h('div', { class: 'vfr-empty' }, 'This form has no record source.')); return; }
    const link = this.linkValues();
    if (link) {   // new child records get the link values (as the field's default)
      data.def = { ...data.def, fields: data.fields.map(f => {
        const l = link.find(x => lc(x.field) === lc(f.name));
        return l && l.value !== null ? { ...f, defaultValue: typeof l.value === 'string' ? `"${l.value.replace(/"/g, '""')}"` : String(l.value) } : f;
      }) };
    }
    const grid = new DatasheetGrid(this.env.mdiHost.ownerDocument, data, {
      changed: () => {}, error: e => this.env.error(e), contextMenu: () => {}, layoutChanged: () => {},
    });
    this.grid = grid;
    this.root.classList.add('vfr-datasheet');
    this.root.append(grid.el);
  }

  private navBar(doc: Document): { el: HTMLElement; update(): void } {
    const pos = h('input', { type: 'text', class: 'ds-nav-pos', 'aria-label': 'Current record' });
    const count = h('span', { class: 'ds-nav-count' });
    const btn = (label: string, title: string, to: () => number) => {
      const b = h('button', { class: 'ds-nav-btn', title, onclick: () => void this.goTo(to()) }, label);
      b.addEventListener('mousedown', e => e.preventDefault());
      return b;
    };
    const first = btn('|◀', 'First Record', () => 0);
    const prev = btn('◀', 'Previous Record', () => this.cur - 1);
    const next = btn('▶', 'Next Record', () => this.cur + 1);
    const last = btn('▶|', 'Last Record', () => Math.max(0, (this.data?.count ?? 1) - 1));
    const add = btn('▶✱', 'New Record', () => this.newRow);
    pos.addEventListener('keydown', e => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const n = Number(pos.value);
      if (Number.isInteger(n) && n >= 1) void this.goTo(Math.min(n, this.data?.count ?? 1) - 1);
    });
    const el = h('div', { class: 'ds-nav vfr-nav' }, h('span', { class: 'ds-nav-label' }, 'Record:'), first, prev, pos, next, last, add, count);
    void doc;
    const update = () => {
      const records = this.data?.count ?? 0;
      pos.value = String(this.cur + 1);
      count.textContent = ` of ${records + (this.isNewRecord && this.dirty ? 1 : 0)}${this.props.FilterOn && this.props.Filter ? ' (Filtered)' : ''}`;
      first.disabled = prev.disabled = this.cur <= 0;
      next.disabled = this.cur >= this.rowCount - 1;
      last.disabled = this.cur >= records - 1;
      add.disabled = !this.canAdd || this.isNewRecord;
    };
    return { el, update };
  }

  // -- control wiring ------------------------------------------------------------------------------------------------

  private wire(ctl: Ctl, view: ControlView): void {
    const el = view.el;
    const type = ctl.c.type;
    el.addEventListener('focusin', e => {
      if (this.silent || e.target !== view.inputEl) return;
      this.onFocus(ctl);
    });
    el.addEventListener('focusout', e => {
      if (this.silent || e.target !== view.inputEl) return;
      const to = e.relatedTarget instanceof Element ? e.relatedTarget : null;
      if (to && el.contains(to)) return;
      this.onBlur(ctl, to);
    });
    el.addEventListener('input', e => {
      if (e.target !== view.inputEl) return;
      const input = view.inputEl as HTMLInputElement;
      if (type === 'ComboBox' && input.dataset.vbPick !== undefined && ctl.list) {
        const row = ctl.list.rows[Number(input.dataset.vbPick)];
        if (row) { void this.run(() => this.userChange(ctl, { value: row[ctl.list!.bound] }, true)); return; }
      }
      const expanded = type === 'ComboBox' ? this.autoExpand(ctl, input, e) : null;
      void this.run(() => this.userChange(ctl, { text: input.value }, false)).then(() => {
        // the painted value must keep the completed tail selected, so the next keystroke replaces it
        if (expanded && input.value === expanded.text) input.setSelectionRange(expanded.from, expanded.text.length);
      });
    });
    el.addEventListener('change', e => {
      if (type !== 'ListBox' || e.target !== view.inputEl || !ctl.list) return;
      const row = ctl.list.rows[(view.inputEl as HTMLSelectElement).selectedIndex];
      if (row) void this.run(() => this.userChange(ctl, { value: row[ctl.list!.bound] }, true));
    });
    el.addEventListener('click', () => {
      if (this.ctlProp(ctl, 'Enabled') === false) return;
      if (type === 'CheckBox' || type === 'ToggleButton' || type === 'OptionButton') {
        void this.run(async () => {
          if (ctl.group) {
            await this.userChange(ctl.group, { value: toDbLoose(prop(ctl.c, 'OptionValue') as VBValue) }, true);
            await this.fire(ctl.group.name, 'Click');
            return;
          }
          const v = this.ctlValue(ctl);
          await this.userChange(ctl, { value: toBool(v === Null ? false : v) ? 0 : (ctl.field?.type === 'yesno' ? 1 : -1) }, true);
          await this.fire(ctl.name, 'Click');
        });
        return;
      }
      void this.run(() => this.fire(ctl.name, 'Click'));
    });
    if (type === 'TabControl') {
      el.addEventListener('vbsstabclick', e => {
        const i = Number((e as CustomEvent<{ index: number }>).detail?.index);
        if (Number.isInteger(i) && i !== Number(ctl.value)) void this.selectPage(ctl, i).catch(err => this.env.error(err));
      });
    }
    el.addEventListener('dblclick', () => void this.run(() => this.fire(ctl.name, 'DblClick')));
    el.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); void this.run(async () => { if (ctl.pending) this.undoControl(ctl); else this.undoRecord(); }); }
    });
  }

  private onFocus(ctl: Ctl): void {
    void this.run(async () => {
      if (this.closed || this.activeCtl === ctl) return;
      if (this.parent && !(await this.parent.enterSubform())) return;
      this.activeCtl = ctl;
      if (this.recordSelected) { this.recordSelected = false; this.paintSelector(); }
      this.showEditText(ctl);
      await this.fire(ctl.name, 'Enter');
      await this.fire(ctl.name, 'GotFocus');
    });
  }

  private onBlur(ctl: Ctl, to: Element | null): void {
    void this.run(async () => {
      if (this.closed || this.activeCtl !== ctl) return;
      if (!(await this.commitControl(ctl))) { this.refocus(ctl); return; }
      // into another part of the window (a subform or the navigation bar) the control keeps being the active one
      await this.fire(ctl.name, 'Exit');
      await this.fire(ctl.name, 'LostFocus');
      if (this.activeCtl === ctl) this.activeCtl = null;
      this.paint(ctl);
      const intoChild = to && [...this.children.values()].some(ch => ch.root.contains(to));
      if (!intoChild && to && !this.root.contains(to) && this.dirty && this.parent) await this.saveRecord();
    });
  }

  /** The main form is left for its subform: its record is saved first (a new one needs its key for the link). */
  async enterSubform(): Promise<boolean> {
    if (this.activeCtl) {
      const ctl = this.activeCtl;
      if (!(await this.commitControl(ctl))) return false;
    }
    if (this.dirty && !(await this.saveRecord())) return false;
    return true;
  }

  private refocus(ctl: Ctl): void {
    this.silent++;
    try { ctl.view?.inputEl?.focus(); } finally { this.silent--; }
  }

  private onKey(e: KeyboardEvent): void {
    if (this.view === 'datasheet') return;
    if (this.recordSelected && (e.key === 'Delete' || e.key === 'Escape')) {
      e.preventDefault();
      const del = e.key === 'Delete';
      this.recordSelected = false;
      this.paintSelector();
      if (del) void this.deleteRecord().catch(err => this.env.error(err));
      return;
    }
    if (e.ctrlKey && !e.altKey && (e.key === ';' || e.key === ':' || e.key === "'") && this.activeCtl?.field && this.activeCtl.view?.inputEl instanceof HTMLInputElement) {
      // Ctrl+; today's date, Ctrl+: the time, Ctrl+' the same field of the previous record
      e.preventDefault();
      const ctl = this.activeCtl, input = ctl.view!.inputEl as HTMLInputElement, now = new Date();
      let text: string | null = null;
      if (e.key === ';') text = `${now.getMonth() + 1}/${now.getDate()}/${now.getFullYear()}`;
      else if (e.key === ':') text = now.toLocaleTimeString('en-US');
      else {
        const prev = this.cur > 0 ? this.data?.row(this.cur - 1) : null;
        const i = this.data && ctl.field ? this.data.fields.indexOf(ctl.field) : -1;
        if (prev && i >= 0) text = this.textOf(ctl, prev[i] as VBValue, true);
      }
      if (text !== null) { input.value = text; void this.run(() => this.userChange(ctl, { text: text! }, false)); }
      return;
    }
    if (e.key === '-' && e.ctrlKey && !e.altKey) { e.preventDefault(); void this.deleteRecord().catch(err => this.env.error(err)); return; }
    if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); void this.run(async () => { if (this.activeCtl) await this.commitControl(this.activeCtl); await this.saveRecord(); }); return; }
    if (e.key === 'PageDown' && this.view === 'single') { e.preventDefault(); void this.goTo(this.cur + 1); return; }
    if (e.key === 'PageUp' && this.view === 'single') { e.preventDefault(); void this.goTo(this.cur - 1); return; }
    if ((e.key === 'Tab' || (e.key === 'Enter' && !(e.target instanceof HTMLTextAreaElement))) && this.activeCtl) {
      const order = this.tabOrder();
      const i = order.indexOf(this.activeCtl);
      const nextI = e.shiftKey ? i - 1 : i + 1;
      if (e.key === 'Enter' || nextI < 0 || nextI >= order.length) {
        e.preventDefault();
        if (nextI >= order.length && !e.shiftKey) { void this.goTo(this.cur + 1).then(ok => { if (ok) order[0]?.view?.inputEl?.focus(); }); return; }
        if (nextI < 0) { void this.goTo(this.cur - 1).then(ok => { if (ok) order[order.length - 1]?.view?.inputEl?.focus(); }); return; }
        order[nextI]?.view?.inputEl?.focus();
      } else { e.preventDefault(); order[nextI]?.view?.inputEl?.focus(); }
    }
  }

  private tabOrder(): Ctl[] {
    return this.ctls
      .filter(c => c.view?.inputEl && c.c.section === 'detail' && this.ctlProp(c, 'TabStop') !== false && this.ctlProp(c, 'Visible') !== false && this.ctlProp(c, 'Enabled') !== false && !this.onHiddenPage(c)
        && !['Label', 'Line', 'Rectangle', 'Image', 'OptionGroup', 'Subform'].includes(c.c.type))
      .sort((a, b) => (Number(prop(a.c, 'TabIndex') ?? 0) - Number(prop(b.c, 'TabIndex') ?? 0)) || (a.c.top - b.c.top) || (a.c.left - b.c.left));
  }

  private focusFirst(): void {
    if (this.view === 'datasheet') { this.grid?.focus(); return; }
    this.tabOrder()[0]?.view?.inputEl?.focus();
  }

  // -- values --------------------------------------------------------------------------------------------------------

  ctl(name: string): Ctl | undefined { return this.byName.get(lc(name)); }
  ctlAt(i: number): Ctl | undefined { return this.ctls[i]; }
  allCtls(): readonly Ctl[] { return this.ctls; }
  hasField(name: string): boolean { return !!this.data?.fields.some(f => lc(f.name) === lc(name)); }
  private fieldDef(name: string): FieldDef | undefined { return this.data?.fields.find(f => lc(f.name) === lc(name)); }

  /** The current record's stored value of a field (with the buffer's changes). */
  recordValue(name: string): DbValue {
    const f = this.fieldDef(name);
    if (!f || !this.data) return null;
    if (this.rowOverride) return this.rowOverride[this.data.fields.indexOf(f)] ?? null;
    if (f.name in this.buffer) return this.buffer[f.name];
    if (this.isNewRecord) return this.newValues?.[f.name] ?? null;
    const row = this.data.row(this.cur);
    return row ? row[this.data.fields.indexOf(f)] : null;
  }
  private savedValue(name: string): DbValue {
    const f = this.fieldDef(name);
    if (!f || !this.data || this.isNewRecord) return null;
    const row = this.data.row(this.cur);
    return row ? row[this.data.fields.indexOf(f)] : null;
  }

  fieldValue(name: string): VBValue { const f = this.fieldDef(name); return f ? vbOf(f, this.recordValue(name)) : Null; }
  fieldOldValue(name: string): VBValue { const f = this.fieldDef(name); return f ? vbOf(f, this.savedValue(name)) : Null; }

  private dbValueOf(ctl: Ctl): DbValue {
    if (ctl.field) {
      if (ctl.pending && 'value' in ctl.pending) return ctl.pending.value;
      return this.recordValue(ctl.field.name);
    }
    return toDbLoose(ctl.value);
  }

  ctlValue(ctl: Ctl): VBValue {
    if (ctl.c.type === 'Subform') return Empty;
    if (ctl.pending && 'text' in ctl.pending) {
      const r = ctl.field ? this.parseFor(ctl, ctl.pending.text) : null;
      if (r?.ok) return vbOf(ctl.field!, r.value);
    }
    if (ctl.field) return vbOf(ctl.field, this.dbValueOf(ctl));
    if (ctl.pending && 'value' in ctl.pending) return ctl.pending.value === null ? Null : ctl.pending.value as VBValue;
    if (ctl.c.type === 'ToggleButton' || ctl.c.type === 'CheckBox' || ctl.c.type === 'OptionButton') {
      if (ctl.group) return ctlEq(this.ctlValue(ctl.group), prop(ctl.c, 'OptionValue') as VBValue);
    }
    return ctl.value;
  }
  ctlOldValue(ctl: Ctl): VBValue { return ctl.field ? vbOf(ctl.field, this.savedValue(ctl.field.name)) : ctl.value; }
  ctlText(ctl: Ctl): string {
    if (ctl.pending && 'text' in ctl.pending) return ctl.pending.text;
    return this.textOf(ctl, this.ctlValue(ctl), this.activeCtl === ctl);
  }
  selection(ctl: Ctl, which: string): VBValue {
    const el = ctl.view?.inputEl as HTMLInputElement | undefined;
    if (!el || typeof el.selectionStart !== 'number') return which === 'seltext' ? '' : 0;
    const a = el.selectionStart ?? 0, b = el.selectionEnd ?? 0;
    return which === 'selstart' ? a : which === 'sellength' ? b - a : el.value.slice(a, b);
  }

  ctlProp(ctl: Ctl, name: string): FormPropValue | undefined {
    const key = Object.keys(ctl.over).find(k => lc(k) === lc(name));
    if (key) return ctl.over[key];
    const pk = Object.keys(ctl.c.props).find(k => lc(k) === lc(name));
    if (pk) return ctl.c.props[pk];
    const d = prop(ctl.c, name);
    if (d !== undefined) return d;
    const canon = ['Visible', 'Enabled', 'Locked', 'TabStop', 'Caption', 'Tag', 'ControlSource', 'RowSource', 'DefaultValue', 'ForeColor', 'BackColor'].find(k => lc(k) === lc(name));
    return canon ? prop(ctl.c, canon) : undefined;
  }

  setCtlProp(ctl: Ctl, name: string, v: FormPropValue): void {
    const canon = ['Visible', 'Enabled', 'Locked', 'Caption', 'BackColor', 'ForeColor', 'Tag', 'TabStop', 'ControlSource', 'RowSource', 'SourceObject', 'DefaultValue', 'LinkChildFields', 'LinkMasterFields', 'ColumnWidths', 'BoundColumn', 'ColumnCount', 'Format']
      .find(k => lc(k) === lc(name)) ?? name;
    ctl.over[canon] = v;
    const upd: Record<string, FormPropValue> = {};
    if (canon === 'Visible') upd.Visible = !!v;
    if (canon === 'Enabled') upd.Enabled = !!v;
    if (canon === 'Locked') upd.Locked = !!v;
    if (canon === 'Caption') upd.Caption = String(v ?? '');
    if (canon === 'BackColor' || canon === 'ForeColor') upd[canon] = Number(v);
    if (Object.keys(upd).length) ctl.view?.update(upd as never);
    if (canon === 'ControlSource') { ctl.fieldName = boundField({ ...ctl.c, props: { ...ctl.c.props, ControlSource: v } }); ctl.field = ctl.fieldName ? this.fieldDef(ctl.fieldName) ?? null : null; this.paint(ctl); }
  }

  moveCtl(ctl: Ctl, which: string, v: number): void {
    const key = ({ left: 'Left', top: 'Top', width: 'Width', height: 'Height' } as Record<string, string>)[which];
    (ctl.c as unknown as Record<string, number>)[which] = v;
    ctl.view?.update({ [key]: v });
  }

  private parseFor(ctl: Ctl, text: string): ReturnType<typeof parseInput> {
    if (ctl.list && text.trim() !== '') {
      const row = lookupRow(ctl.list, text);
      if (row) return ctl.field ? (typeof row[ctl.list.bound] === 'string' && ctl.field.type !== 'text' ? parseInput(ctl.field, String(row[ctl.list.bound])) : { ok: true, value: row[ctl.list.bound] }) : { ok: true, value: row[ctl.list.bound] };
      if (ctl.list.limitToList) return { ok: false, error: "The text you entered isn't an item in the list.\n\nSelect an item from the list, or enter text that matches one of the listed items." };
    }
    if (ctl.field) return parseInput(ctl.field, text);
    return { ok: true, value: text === '' ? null : text };
  }

  /** What a control shows for `v` (Format; a combo's display column; the edit text while it has the focus). */
  private textOf(ctl: Ctl, v: VBValue, editing: boolean): string {
    if (v === Null || v === Empty || v === null || v === undefined) return '';
    if (ctl.list) {
      const t = lookupText(ctl.list, toDbLoose(v));
      if (t !== undefined) return t;
    }
    const fmt = String(this.ctlProp(ctl, 'Format') ?? '').trim();
    if (ctl.field && !editing && !fmt) return displayText(ctl.field, toDb(v, kindOf(ctl.field)));
    if (ctl.field && editing) return editText(ctl.field, toDb(v, kindOf(ctl.field)));
    if (fmt && !editing) { try { return formatValue(v, fmt, 'en-US'); } catch { /* as text */ } }
    return typeof v === 'boolean' ? (v ? 'True' : 'False') : toStr(v);
  }

  /** The renderer properties that show value `v`. */
  private displayProps(ctl: Ctl, v: VBValue | null, editing: boolean): Record<string, string | number | boolean> {
    const type = ctl.c.type;
    const val = v ?? Null;
    switch (type) {
      case 'TextBox': return { Text: this.textOf(ctl, val, editing), Locked: this.isLocked(ctl) };
      case 'ComboBox': return { Text: this.textOf(ctl, val, editing) };
      case 'CheckBox': case 'ToggleButton': return { Value: val !== Null && toBool(val) ? 1 : 0 };
      case 'OptionButton': return { Value: val !== Null && toBool(val) };
      case 'ListBox': {
        const i = ctl.list ? ctl.list.rows.findIndex(r => sameKey(r[ctl.list!.bound], toDbLoose(val))) : -1;
        return { ListIndex: i };
      }
      default: return {};
    }
  }

  private isLocked(ctl: Ctl): boolean {
    return !!this.ctlProp(ctl, 'Locked') || !!ctl.calc || (!!ctl.field && (!this.editable || ctl.field.type === 'autonumber'));
  }

  private paint(ctl: Ctl): void {
    if (!ctl.view) return;
    if (ctl.calc && ctl.c.type === 'TextBox') { ctl.view.update({ Text: ctl.calc.fn ? this.textOf(ctl, ctl.value, false) : '#Name?', Locked: true }); return; }
    const editing = this.activeCtl === ctl;
    if (ctl.pending && 'text' in ctl.pending) return;   // what the user typed stays
    let v = this.ctlValue(ctl);
    if (ctl.c.type === 'OptionButton' || ((ctl.c.type === 'CheckBox' || ctl.c.type === 'ToggleButton') && ctl.group)) v = ctl.group ? ctlEq(this.ctlValue(ctl.group), prop(ctl.c, 'OptionValue') as VBValue) : v;
    ctl.view.update(this.displayProps(ctl, v, editing));
    if (ctl.view.inputEl && ctl.c.type === 'TextBox') (ctl.view.inputEl as HTMLInputElement).readOnly = this.isLocked(ctl);
  }

  private showEditText(ctl: Ctl): void {
    if (ctl.c.type !== 'TextBox' || ctl.pending || ctl.calc) return;
    const t = this.textOf(ctl, this.ctlValue(ctl), true);
    const el = ctl.view?.inputEl as HTMLInputElement | undefined;
    if (el && el.value !== t) { el.value = t; el.select?.(); }
  }

  refreshAll(): void {
    for (const c of this.ctls) this.paint(c);
    this.paintSelector();
    this.nav?.update();
  }

  /** The record selector was clicked: the record is selected (Delete removes it) and the keyboard focus leaves the controls. */
  private async selectRecord(row: number, live: boolean): Promise<void> {
    if (this.closed || this.view === 'datasheet') return;
    if (!live && !(await this.goTo(row))) return;
    if (this.activeCtl && !(await this.commitControl(this.activeCtl))) return;
    this.recordSelected = true;
    this.root.tabIndex = -1;
    this.root.focus();
    this.paintSelector();
  }
  private recordSelected = false;

  private paintSelector(): void {
    const s = this.selectorEl;
    if (!s) return;
    s.classList.toggle('vfr-picked', this.recordSelected);
    s.classList.toggle('vfr-current', !this.dirty);
    s.classList.toggle('vfr-dirty', this.dirty);
    s.classList.toggle('vfr-new', this.isNewRecord && !this.dirty);
  }

  // -- editing -------------------------------------------------------------------------------------------------------

  /**
   * AutoExpand: typing in a combo box completes the text with the first list entry that starts with it, the added
   * tail selected. Deleting, a text with a selection in the middle and an unknown prefix leave the text alone.
   */
  private autoExpand(ctl: Ctl, input: HTMLInputElement, e: Event): { text: string; from: number } | null {
    if (this.ctlProp(ctl, 'AutoExpand') === false || !ctl.list) return null;
    if (String((e as InputEvent).inputType ?? '').startsWith('delete')) return null;
    const typed = input.value;
    if (!typed || input.selectionStart !== typed.length || input.dataset.vbPick !== undefined) return null;
    const lc = typed.toLowerCase();
    for (const r of ctl.list.rows) {
      const v = r[ctl.list.shown];
      if (v === null || typeof v === 'object') continue;
      const text = String(v);
      if (text.length > typed.length && text.toLowerCase().startsWith(lc)) {
        input.value = typed + text.slice(typed.length);
        input.setSelectionRange(typed.length, input.value.length);
        return { text: input.value, from: typed.length };
      }
    }
    return null;
  }

  /** The user typed or picked: the record gets dirty (BeforeInsert on a new one), Change fires; a pick commits at once. */
  private async userChange(ctl: Ctl, p: NonNullable<Pending>, commit: boolean): Promise<void> {
    if (this.closed) return;
    if (this.isLocked(ctl) && !(ctl.c.type === 'TextBox' && !ctl.field && !ctl.calc && !this.ctlProp(ctl, 'Locked'))) {
      if (ctl.field || ctl.calc || this.ctlProp(ctl, 'Locked')) { this.paint(ctl); return; }
    }
    if (ctl.field && !(await this.makeDirty())) { ctl.pending = null; this.paint(ctl); return; }
    ctl.pending = p;
    if ('text' in p) await this.fire(ctl.name, 'Change');
    else if (ctl.c.type === 'ComboBox') { await this.fire(ctl.name, 'Change'); }
    if (commit) {
      if (await this.commitControl(ctl)) this.paint(ctl);
    }
    this.refreshAll();
  }

  /** First change of the record: BeforeInsert (new record) and Dirty, both with Cancel. */
  private async makeDirty(): Promise<boolean> {
    if (this.dirty) return true;
    if (this.isNewRecord && await this.fireCancel('Form', 'BeforeInsert')) return false;
    if (await this.fireCancel('Form', 'Dirty')) return false;
    this.dirty = true;
    this.paintSelector();
    this.nav?.update();
    return true;
  }

  /** A control's pending change into the record: parse, field rules, BeforeUpdate (Cancel), AfterUpdate. */
  private async commitControl(ctl: Ctl): Promise<boolean> {
    const p = ctl.pending;
    if (!p) return true;
    let value: DbValue;
    if ('text' in p) {
      if (ctl.list && p.text.trim() !== '' && !lookupRow(ctl.list, p.text) && ctl.list.limitToList) {
        const [, response] = await this.fire(ctl.name, 'NotInList', p.text, 1);
        const r = Number(response.value);
        if (r === 2) { await this.loadList(ctl); }   // acDataErrAdded: the list is read again
        else if (r === 0) return false;              // acDataErrContinue: no message
      }
      const r = this.parseFor(ctl, p.text);
      if (!r.ok) { await this.message(r.error); return false; }
      value = r.value;
    } else value = p.value;
    if (ctl.field && value !== null) {
      const problem = validateField(ctl.field, value);
      if (problem) { await this.message(problem); return false; }
    }
    const rule = String(this.ctlProp(ctl, 'ValidationRule') ?? '').trim();
    if (rule && value !== null && !(await this.checkControlRule(ctl, rule, value))) {
      await this.message(String(this.ctlProp(ctl, 'ValidationText') ?? '') || `The value violates the validation rule for the control '${ctl.name}'.`);
      return false;
    }
    if (await this.fireCancel(ctl.name, 'BeforeUpdate')) return false;
    ctl.pending = null;
    if (ctl.field) this.buffer[ctl.field.name] = value;
    else ctl.value = value === null ? Null : ctl.field ? value as VBValue : toVBLoose(value);
    await this.fire(ctl.name, 'AfterUpdate');
    this.paint(ctl);
    if (ctl.c.type === 'OptionGroup') for (const c of this.ctls) if (c.group === ctl) this.paint(c);
    await this.recalc();
    return true;
  }

  private async checkControlRule(ctl: Ctl, rule: string, value: DbValue): Promise<boolean> {
    const f = ctl.field ?? ({ name: ctl.name, type: typeof value === 'number' ? 'number' : 'text', validationRule: rule } as unknown as FieldDef);
    return validateField({ ...f, validationRule: rule, required: false }, value) === null;
  }

  private async message(text: string): Promise<void> {
    await this.env.msgBox(text, 48, 'VibeDB');
  }

  /** Saves the record buffer: Form BeforeUpdate (Cancel), rules, write, AfterUpdate, AfterInsert. False when it could not. */
  async saveRecord(): Promise<boolean> {
    if (!this.dirty || !this.data) return true;
    if (this.activeCtl && !(await this.commitControl(this.activeCtl))) return false;
    for (const c of this.ctls) if (c.pending && !(await this.commitControl(c))) return false;
    if (await this.fireCancel('Form', 'BeforeUpdate')) return false;
    const data = this.data, adding = this.isNewRecord;
    const record: Record<string, DbValue> = {};
    for (const f of data.fields) record[f.name] = this.recordValue(f.name);
    for (const f of data.fields) {
      if (f.type === 'autonumber' || (!adding && !(f.name in this.buffer))) continue;
      const problem = validateField(f, record[f.name]);
      if (problem) { await this.message(problem); return false; }
    }
    const problem = validateRecord(data.def, record);
    if (problem) { await this.message(problem); return false; }
    try {
      if (adding) {
        const values = Object.fromEntries(data.fields.filter(f => f.type !== 'autonumber').map(f => [f.name, record[f.name]]));
        this.cur = await data.insert(values);
      } else await data.update(this.cur, this.buffer);
    } catch (e) {
      await this.message(data.errorText(e));
      return false;
    }
    this.buffer = {};
    this.newValues = null;
    this.dirty = false;
    await this.fire('Form', 'AfterUpdate');
    if (adding) await this.fire('Form', 'AfterInsert');
    await this.loadAggregates();
    await this.recalc();
    this.refreshAll();
    this.renderRows();
    return true;
  }

  /** Esc on a control: its change is dropped. */
  undoControl(ctl: Ctl): void {
    ctl.pending = null;
    this.paint(ctl);
    if (this.activeCtl === ctl) this.showEditText(ctl);
  }

  /** Esc twice / Me.Undo: the record's changes are dropped (Form_Undo with Cancel). */
  undoRecord(): void {
    void (async () => {
      if (!this.dirty) return;
      if (await this.fireCancel('Form', 'Undo')) return;
      for (const c of this.ctls) c.pending = null;
      this.buffer = {};
      this.dirty = false;
      if (this.isNewRecord) this.newValues = this.defaults();
      await this.recalc();
      this.refreshAll();
    })();
  }

  setValueFromCode(ctl: Ctl, v: VBValue): void | Promise<void> {
    if (ctl.c.type === 'TabControl') return this.selectPage(ctl, Math.trunc(toNumber(v)));
    if (ctl.calc) throw new Error('2448|You can\'t assign a value to this object.');
    if (ctl.field) {
      // a value set by code: the record is dirty at once (no Dirty event, as in the classic tool)
      if (!this.editable) throw new Error('2448|You can\'t assign a value to this object.');
      this.dirty = true;
      ctl.pending = null;
      this.buffer[ctl.field.name] = v === Null || v === Empty ? null : toDb(v, kindOf(ctl.field));
      this.paint(ctl);
      this.refreshAll();
      return this.recalc();
    }
    ctl.pending = null;
    ctl.value = v;
    this.paint(ctl);
    if (ctl.c.type === 'OptionGroup') for (const c of this.ctls) if (c.group === ctl) this.paint(c);
    return this.recalc();
  }

  setFieldFromCode(name: string, v: VBValue): Promise<void> {
    const f = this.fieldDef(name)!;
    if (!this.editable) throw new Error('2448|You can\'t assign a value to this object.');
    this.dirty = true;
    this.buffer[f.name] = v === Null || v === Empty ? null : toDb(v, kindOf(f));
    for (const c of this.ctls) if (c.field === f) this.paint(c);
    this.refreshAll();
    return this.recalc();
  }

  /** Me.Dirty = False: the record is saved (error 2101 when it cannot be). */
  async saveFromCode(): Promise<void> {
    if (!(await this.saveRecord()) && this.dirty) throw new Error('2101|The setting you entered isn\'t valid for this property.');
  }

  async setFocusFromCode(ctl: Ctl): Promise<void> {
    const el = ctl.view?.inputEl;
    if (!el || this.onHiddenPage(ctl) || this.ctlProp(ctl, 'Visible') === false) throw new Error('2110|VibeDB can\'t move the focus to the control.');
    el.focus();
  }

  focusForm(): void { if (!this.shown) this.setVisible(true); this.win?.activate(); this.focusFirst(); }

  // -- visibility, dialogs -------------------------------------------------------------------------------------------

  get visible(): boolean { return this.shown && !this.closed; }

  /** Me.Visible: hiding a dialog form lets the code that opened it go on (it can still read the form's values). */
  setVisible(v: boolean): void {
    if (v === this.shown || this.closed) return;
    this.shown = v;
    if (this.win) this.win.el.style.display = v ? '' : 'none';
    else if (this.root) this.root.style.display = v ? '' : 'none';
    if (this.veil) this.veil.style.display = v ? '' : 'none';
    if (v) this.win?.activate();
    else this.releaseWaiters();
  }

  /** Resolves when the form is hidden or closed. */
  whenHiddenOrClosed(): Promise<void> {
    if (!this.visible) return Promise.resolve();
    return new Promise(r => this.hideWaiters.push(r));
  }

  private releaseWaiters(): void {
    for (const w of this.hideWaiters.splice(0)) w();
  }

  /** Opened with acDialog: the code that opened it waits until it is hidden or closed. */
  get isDialog(): boolean { return this.opts.windowMode === 'dialog'; }
  /** Blocks the rest of the MDI area while it is open: acDialog or the Modal property (not for a subform). */
  get isModal(): boolean { return !this.parent && (this.opts.windowMode === 'dialog' || !!this.props.Modal); }

  /** The title bar by BorderStyle, ControlBox, MinMaxButtons and CloseButton. */
  private chrome(): void {
    const win = this.win;
    if (!win) return;
    const bs = this.props.BorderStyle;
    const bar = win.el.querySelector<HTMLElement>(':scope > .title-bar');
    const controls = bar?.querySelector<HTMLElement>('.title-bar-controls');
    if (bs === 'none') win.el.classList.add('vfr-noborder');
    if (bs === 'dialog') win.el.classList.add('vfr-dialogborder');
    if (!this.props.ControlBox || bs === 'none') win.el.classList.add('vfr-nocontrol');
    const close = controls?.querySelector<HTMLElement>('.tb98-close');
    if (close && !this.props.CloseButton) close.setAttribute('aria-disabled', 'true');
    if (controls && close && this.props.ControlBox && this.props.MinMaxButtons && bs !== 'dialog' && bs !== 'none') {
      const mk = (cls: string, title: string, fn: () => void) => {
        const b = h('span', { class: `tb98-btn ${cls}`, role: 'button', title, 'aria-label': title });
        b.addEventListener('mousedown', e => e.stopPropagation());
        b.addEventListener('click', e => { e.stopPropagation(); fn(); });
        return b;
      };
      controls.prepend(
        mk('vfr-btn-min', 'Minimize', () => this.setWindowState(this.windowState === 'min' ? 'restore' : 'minimize')),
        mk('vfr-btn-max', 'Maximize', () => this.setWindowState(this.windowState === 'max' ? 'restore' : 'maximize')),
      );
    }
  }

  private savedGeom: { left: string; top: string; width: string; height: string } | null = null;
  get windowState(): 'normal' | 'min' | 'max' {
    const c = this.win?.el.classList;
    return c?.contains('vfr-max') ? 'max' : c?.contains('vfr-min') ? 'min' : 'normal';
  }

  /** Maximize / Minimize / Restore inside the MDI area (DoCmd.Maximize and the title bar buttons). */
  setWindowState(how: 'maximize' | 'minimize' | 'restore'): void {
    const el = this.win?.el, host = this.env.mdiHost;
    if (!el) return;
    const s = el.style;
    if (how === 'restore') {
      if (this.savedGeom) { Object.assign(s, this.savedGeom); this.savedGeom = null; }
      el.classList.remove('vfr-max', 'vfr-min');
      return;
    }
    if (!this.savedGeom) this.savedGeom = { left: s.left, top: s.top, width: s.width, height: s.height };
    el.classList.toggle('vfr-max', how === 'maximize');
    el.classList.toggle('vfr-min', how === 'minimize');
    if (how === 'maximize') Object.assign(s, { left: '0px', top: '0px', width: `${host.clientWidth || 800}px`, height: `${host.clientHeight || 600}px` });
    else Object.assign(s, { left: '0px', top: `${Math.max(0, (host.clientHeight || 600) - 22)}px`, width: '160px', height: '20px' });
  }

  // -- DoCmd ---------------------------------------------------------------------------------------------------------

  /** DoCmd.GoToRecord: acPrevious 0, acNext 1, acFirst 2, acLast 3, acGoTo 4, acNewRec 5. Error 2105 when it cannot. */
  async goToRecord(kind: number, offset: number): Promise<void> {
    const cant = () => new Error('2105|You can\'t go to the specified record.');
    if (!this.data) throw cant();
    const count = this.data.count;
    let to: number;
    switch (kind) {
      case 0: to = this.cur - offset; break;
      case 1: to = this.cur + offset; break;
      case 2: to = 0; break;
      case 3: to = Math.max(0, count - 1); break;
      case 4: to = offset - 1; break;
      case 5: if (!this.canAdd) throw cant(); to = this.newRow; break;
      default: throw new Error('2498|An expression you entered is the wrong data type for one of the arguments.');
    }
    if (to < 0 || to >= this.rowCount) throw cant();
    if (!(await this.goTo(to)) && this.cur !== to) throw cant();
  }

  /**
   * DoCmd.FindRecord (basic): the first record from the top (or after the current one) whose field matches. `match`:
   * acAnywhere 0, acEntire 1, acStart 2. Searches the active control's field, or every field.
   */
  async findRecord(what: string, match: number, matchCase: boolean, onlyCurrent: boolean, fromTop: boolean): Promise<boolean> {
    const data = this.data;
    if (!data) return false;
    await data.load(0, data.count);
    const field = onlyCurrent && this.activeCtl?.field ? data.fields.indexOf(this.activeCtl.field) : -1;
    const norm = (s: string) => (matchCase ? s : s.toLowerCase());
    const w = norm(what);
    const hit = (v: DbValue) => {
      if (v === null || typeof v === 'object') return false;
      const s = norm(String(v));
      return match === 0 ? s.includes(w) : match === 2 ? s.startsWith(w) : s === w;
    };
    for (let i = fromTop ? 0 : this.cur + 1; i < data.count; i++) {
      const row = data.row(i);
      if (!row) continue;
      if (field >= 0 ? hit(row[field]) : row.some(hit)) { await this.goTo(i); return true; }
    }
    return false;
  }

  /** DoCmd.ApplyFilter / ShowAllRecords. */
  async applyFilter(where: string | null): Promise<void> {
    if (where === null) this.props.FilterOn = false;
    else { this.props.Filter = where; this.props.FilterOn = true; }
    await this.requery();
  }

  // -- records -------------------------------------------------------------------------------------------------------

  private defaults(): Record<string, DbValue> {
    const out: Record<string, DbValue> = {};
    for (const f of this.data?.fields ?? []) out[f.name] = f.type === 'autonumber' ? null : defaultFor(f);
    for (const c of this.ctls) {
      if (!c.field) continue;
      const d = String(this.ctlProp(c, 'DefaultValue') ?? '').trim();
      if (!d) continue;
      const lit = /^"(.*)"$/.exec(d)?.[1] ?? d.replace(/^=/, '');
      const r = parseInput(c.field, lit);
      if (r.ok) out[c.field.name] = r.value;
    }
    for (const l of this.linkValues() ?? []) {
      const f = this.fieldDef(l.field);
      if (f && l.value !== null) out[f.name] = l.value;
    }
    return out;
  }

  /** Moves to record `row` (the new record at count): saves the current one first. */
  goTo(row: number): Promise<boolean> {
    return this.run(async () => {
      if (!this.data || this.view === 'datasheet') return false;
      row = Math.max(0, Math.min(this.rowCount - 1, row));
      if (row === this.cur) return true;
      if (this.activeCtl && !(await this.commitControl(this.activeCtl))) return false;
      if (!(await this.saveRecord())) return false;
      await this.enterRecord(row, false);
      return true;
    });
  }

  private async enterRecord(row: number, first: boolean): Promise<void> {
    this.buffer = {};
    this.dirty = false;
    this.recordSelected = false;
    for (const c of this.ctls) c.pending = null;
    if (this.view === 'datasheet') {
      await this.grid?.reset(0);
      await this.fire('Form', 'Current');
      return;
    }
    this.cur = Math.max(0, Math.min(this.rowCount - 1, row));
    if (this.data && !this.isNewRecord) await this.data.load(this.cur, this.cur + 1);
    this.newValues = this.isNewRecord ? this.defaults() : null;
    if (first) await this.loadAggregates();
    await this.recalc();
    this.refreshAll();
    this.renderRows();
    this.scrollToCurrent();
    const active = this.activeCtl;
    if (active) this.showEditText(active);
    await this.fire('Form', 'Current');
    for (const child of this.children.values()) await child.relink();
  }

  /** The main form moved: the subform shows the records that belong to its current record. */
  async relink(): Promise<void> {
    await this.run(async () => {
      if (this.dirty && !(await this.saveRecord())) return;
      if (this.view === 'datasheet') {
        await this.applyScope(true);
        this.root.replaceChildren();
        this.buildDatasheet();
        await this.grid?.reset(0);
        await this.fire('Form', 'Current');
        return;
      }
      await this.applyScope(true);
      await this.enterRecord(this.props.DataEntry ? this.newRow : 0, true);
    });
  }

  requery(): Promise<void> {
    return this.run(async () => {
      if (this.activeCtl && !(await this.commitControl(this.activeCtl))) return;
      if (!(await this.saveRecord())) return;
      await this.applyScope(true);
      if (this.view === 'datasheet') { await this.grid?.reset(0); return; }
      await this.enterRecord(this.props.DataEntry ? this.newRow : 0, true);
    });
  }

  /** Me.Refresh: the current record's values read again (stays on it). */
  refresh(): Promise<void> {
    return this.run(async () => {
      if (!this.data) return;
      if (!(await this.saveRecord())) return;
      const key = this.data.keyOf(this.cur);
      await this.data.requery();
      const at = key ? this.data.indexOf(key) : this.cur;
      this.cur = Math.max(0, Math.min(this.rowCount - 1, at < 0 ? this.cur : at));
      await this.data.load(this.cur, this.cur + 1);
      await this.loadAggregates();
      await this.recalc();
      this.refreshAll();
      this.renderRows();
    });
  }

  async filterChanged(toggled: boolean): Promise<void> {
    if (!toggled && !this.props.FilterOn && !this.props.OrderByOn) return;
    await this.requery();
  }

  async setRecordSource(src: string): Promise<void> {
    this.props.RecordSource = src;
    await this.run(async () => {
      this.dirty = false;
      this.buffer = {};
      await this.loadRecords();
      if (this.view === 'datasheet') { this.root.replaceChildren(); this.buildDatasheet(); await this.grid?.reset(0); return; }
      await this.enterRecord(0, true);
    });
  }

  setCaption(s: string): void {
    this.caption = s;
    this.win?.setTitle(s);
  }

  async requeryList(ctl: Ctl): Promise<void> {
    await this.loadList(ctl);
    this.paint(ctl);
  }

  async reloadSubform(ctl: Ctl): Promise<void> {
    await this.children.get(ctl.c.id)?.close(true);
    this.children.delete(ctl.c.id);
    await this.openSubform(ctl);
  }

  subform(ctl: Ctl): FormRuntime | undefined { return this.children.get(ctl.c.id); }

  /** Delete Record: Delete (Cancel), BeforeDelConfirm (Cancel, Response), the confirmation, AfterDelConfirm (Status). */
  deleteRecord(): Promise<boolean> {
    return this.run(async () => {
      if (!this.data || this.data.readOnly || !this.props.AllowDeletions) return false;
      if (this.isNewRecord) { this.undoRecord(); return false; }
      if (await this.fireCancel('Form', 'Delete')) return false;
      const [cancel, response] = await this.fireOne(true, 'Form', 'BeforeDelConfirm', [0, 1]);
      if (toBool(cancel.value)) { await this.fire('Form', 'AfterDelConfirm', 2); return false; }
      if (Number(response.value) !== 0 && this.env.warnings()) {   // SetWarnings False skips the confirmation
        const r = await this.env.msgBox('You are about to delete 1 record(s).\n\nIf you click Yes, you won\'t be able to undo this Delete operation.\nAre you sure you want to delete these records?', 4 + 48, 'VibeDB');
        if (r !== 6) { await this.fire('Form', 'AfterDelConfirm', 1); return false; }
      }
      try {
        await this.data.remove(this.cur, this.cur + 1);
      } catch (e) {
        await this.message(this.data.errorText(e, true));
        return false;
      }
      await this.fire('Form', 'AfterDelConfirm', 0);
      await this.loadAggregates();
      await this.enterRecord(Math.min(this.cur, Math.max(0, this.data.count - 1)), false);
      return true;
    });
  }

  // -- calculated controls -------------------------------------------------------------------------------------------

  aggregate(i: number): VBValue { return this.aggregates.get(i) ?? Null; }

  private async loadAggregates(): Promise<void> {
    const data = this.data;
    if (!data) return;
    for (const ctl of this.ctls) {
      for (const { index, agg } of ctl.calc?.aggregates ?? []) {
        const anchor = data.source ? '__src' : data.def.name;
        const expr = aggregateSql(agg, anchor);
        if (!expr) { this.aggregates.set(index, '#Error'); continue; }
        const from = data.source ? `(${data.source.sql}) AS "__src"` : `"${data.def.name.replace(/"/g, '""')}"`;
        const w = data.scope.where;
        try {
          const r = await this.env.vdb.query(`SELECT ${expr} FROM ${from}${w ? ` WHERE ${w.sql}` : ''}`, [...(data.source?.params ?? []), ...(w?.params ?? [])]);
          const v = r.rows[0]?.[0] ?? null;
          this.aggregates.set(index, v === null ? Null : typeof v === 'object' ? Null : v);
        } catch {
          this.aggregates.set(index, '#Error');
        }
      }
    }
  }

  /** A display-only row's calculated control: evaluated with that row's values standing in for the current record. */
  private calcForRow(ctl: Ctl, values: DbValue[]): Promise<VBValue> {
    return this.calcExclusive(async () => {
      if (this.closed) return Null;
      this.rowOverride = values;
      try { return await this.env.call(this, ctl.calc!.fn!); } finally { this.rowOverride = null; }
    });
  }
  /** Calculated controls run one at a time: a row's override must never be seen by the current record's own evaluation. */
  private calcExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.rowCalcs.then(fn);
    this.rowCalcs = p.catch(() => Null);
    return p;
  }
  private rowCalcs: Promise<unknown> = Promise.resolve();
  private rowOverride: DbValue[] | null = null;

  /** Every calculated control evaluated again (after a change, a move, Me.Recalc). */
  async recalc(): Promise<void> {
    for (const ctl of this.ctls) {
      if (!ctl.calc) continue;
      ctl.value = ctl.calc.fn ? await this.calcExclusive(() => this.env.call(this, ctl.calc!.fn!)) : '#Name?';
      this.paint(ctl);
    }
  }

  // -- lists ---------------------------------------------------------------------------------------------------------

  listRows(ctl: Ctl): DbValue[][] { return ctl.list?.rows ?? []; }
  listIndex(ctl: Ctl): number {
    if (!ctl.list) return -1;
    const v = toDbLoose(this.ctlValue(ctl));
    return ctl.list.rows.findIndex(r => sameKey(r[ctl.list!.bound], v));
  }
  column(ctl: Ctl, col: number, row?: number): VBValue {
    const r = row === undefined ? this.listIndex(ctl) : row;
    const v = ctl.list?.rows[r]?.[col];
    return v === undefined || v === null || typeof v === 'object' ? Null : v;
  }
  itemData(ctl: Ctl, row: number): VBValue {
    const v = ctl.list?.rows[row]?.[ctl.list.bound];
    return v === undefined || v === null || typeof v === 'object' ? Null : v;
  }

  // -- Recordset / Bookmark ------------------------------------------------------------------------------------------

  /** Me.RecordsetClone: a DAO recordset over the same records in the same order (its AbsolutePosition is our row). */
  recordsetClone(): Promise<VBObject> {
    const data = this.data;
    if (!data) throw new Error('7951|You entered an expression that has an invalid reference to the RecordsetClone property.');
    const from = data.source ? `(${data.source.sql}) AS "__src"` : `"${data.def.name.replace(/"/g, '""')}"`;
    const w = data.scope.where;
    const order = data.scope.orderBy ? ` ORDER BY ${data.scope.orderBy}` : data.source ? '' : ' ORDER BY rowid';
    const params = [...(data.source?.params ?? []), ...(w?.params ?? [])];
    let sql = `SELECT * FROM ${from}${w ? ` WHERE ${w.sql}` : ''}${order}`;
    params.forEach((p, i) => { sql = sql.replace(new RegExp(`\\?${i + 1}(?!\\d)|\\?(?!\\d)`), sqlLiteral(p)); });
    return this.env.openRecordset(sql).then(rs => (this.clone = rs));
  }

  bookmark(): VBValue { return `vdb:${this.cur}`; }

  async setBookmark(v: VBValue): Promise<void> {
    const s = toStr(v);
    let row: number;
    if (s.startsWith('vdb:')) row = Number(s.slice(4));
    else if (this.clone) row = Number(this.clone.getMember('AbsolutePosition', []));
    else throw new Error('3159|Not a valid bookmark.');
    if (!Number.isFinite(row) || row < 0) throw new Error('3159|Not a valid bookmark.');
    await this.goTo(row);
  }

  // -- closing -------------------------------------------------------------------------------------------------------

  private requestClose(): boolean {
    if (this.closed) return true;
    void this.close(false);
    return false;
  }

  /**
   * Saves the record (or keeps the form open when it cannot be saved), Exit / LostFocus of the active control, Unload
   * (Cancel), Deactivate, Close. `force`: the program or the database is closing (no Cancel).
   */
  async close(force: boolean): Promise<boolean> {
    if (this.closed) return true;
    const ok = await this.run(async () => {
      for (const child of this.children.values()) if (!(await child.saveOrDiscard(force))) return false;
      if (!(await this.saveOrDiscard(force))) return false;
      if (this.activeCtl) { await this.fire(this.activeCtl.name, 'Exit'); await this.fire(this.activeCtl.name, 'LostFocus'); }
      if (await this.fireCancel('Form', 'Unload') && !force) return false;
      if (!this.parent) await this.fire('Form', 'Deactivate');
      await this.fire('Form', 'Close');
      return true;
    });
    if (!ok) return false;
    for (const child of this.children.values()) await child.close(true);
    this.closed = true;
    if (this.win) { this.win.onClose = undefined; this.win.close(); }
    else this.root?.remove();
    this.veil?.remove();
    this.env.closed(this);
    this.releaseWaiters();
    return true;
  }

  /** Before closing: a dirty record is saved; when that fails the user may discard it (always, when forced). */
  private async saveOrDiscard(force: boolean): Promise<boolean> {
    if (this.view === 'datasheet') return (await this.grid?.leaveRecord()) ?? true;
    if (!this.dirty) return true;
    if (await this.saveRecord()) return true;
    if (force) return true;
    const r = await this.env.msgBox('This record can\'t be saved at this time.\n\nDo you want to close the form anyway (your changes are lost)?', 4 + 48, 'VibeDB');
    if (r !== 6) return false;
    this.dirty = false;
    this.buffer = {};
    return true;
  }

  get isClosed(): boolean { return this.closed; }

  /** Closes without events (the program ended). */
  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    for (const child of this.children.values()) child.dispose();
    if (this.win) { this.win.onClose = undefined; this.win.close(); } else this.root?.remove();
    this.veil?.remove();
    this.releaseWaiters();
  }
}

// -- helpers -----------------------------------------------------------------------------------------------------------

function cellText(v: DbValue): string { return v === null || typeof v === 'object' ? '' : String(v); }

function vbOf(f: FieldDef, v: DbValue): VBValue { return v === null ? Null : vbValueOf(f, v); }

/** A VBA value as a database value without a field to go by. */
function toDbLoose(v: VBValue): DbValue {
  if (v === Null || v === Empty || v === null || v === undefined) return null;
  if (typeof v === 'boolean') return v ? -1 : 0;
  if (typeof v === 'number' || typeof v === 'string') return v;
  return toStr(v);
}

function toVBLoose(v: DbValue): VBValue {
  if (v === null || typeof v === 'object') return Null;
  return toVB(v, typeof v === 'number' ? 'double' : 'text');
}

function sameKey(a: DbValue, b: DbValue): boolean {
  return a !== null && b !== null && typeof a !== 'object' && typeof b !== 'object' && String(a) === String(b);
}

function ctlEq(group: VBValue, optionValue: VBValue): boolean {
  if (group === Null || group === Empty) return false;
  return toStr(group) === toStr(optionValue);
}

function sqlLiteral(v: DbValue): string {
  if (v === null || typeof v === 'object') return 'NULL';
  if (typeof v === 'number') return String(v);
  return `'${String(v).replace(/'/g, "''")}'`;
}
