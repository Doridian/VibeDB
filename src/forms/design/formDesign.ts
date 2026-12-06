// The Form Design window: the form's sections stacked under rulers, with grid dots, section bars and edges to drag;
// controls drawn as they will look, selected, moved and resized with the mouse or keys; the Toolbox, Field List and
// property sheet palettes; Edit / View / Format menus; saving into the form's vdb_objects row.

import type { FontValue } from '@vb/model/types';
import { createMdiWindow, type MdiWindow } from '@vb/ui98/mdiWindow';
import { h } from '@vb/ui98/dom';
import { inputBox98, messageBox98, showDialog98, vbCancel, vbNo, vbYes } from '@vb/ui98/dialogs';
import { showColorDialog } from '@vb/ide/propertyEditors';
import { expressionBuilder, type ExpressionContext } from '../../shell/expressionBuilder';
import { popupMenu, type PopupItem } from '@vb/ui98/popup';
import { nextName, validObjectName } from '../../db/vdbFile';
import type { QuerySource } from '../../query/queryTypes';
import { ICONS, iconUrl } from '../../shell/icons';
import {
  DEFAULT_FONT, DEFAULT_SIZE, EVENT_PROCEDURE, nextControlName, prop, section, type FormControl, type FormControlType, type FormDef,
} from '../formModel';
import { FORM_FLAVOR, type DesignFlavor } from './flavor';
import { controlBody, cssColor, px } from './controlView';
import {
  GRID, TWIPS_PER_PX, UndoStack, addControl, addFieldControls, alignControls, assignPages, autoTabOrder, byId, changeToTypes,
  changeType, copyControls, deleteControls, deletePage, guessLinks, hiddenByPages, insertPage, setPageOrder, setTabOrder,
  shownPage, tabOrderList, tabPages, TABBABLE, growToFit, labelOf, moveControls, textWidth, moveSet, nudge, pasteControls, reorder, resizeRect, sizeControls, snap,
  type AlignHow, type ControlClip, type DesignField, type Handle, type Rect, type SizeHow,
} from './designOps';
import { FD_ICONS } from './formIcons';
import { orderDialog } from './orderDialog';
import { FieldList, PropertySheet, Toolbox } from './palettes';
import { builderOf, parseColor, spaced, type PropDef, type Target } from './propertyDefs';
import './formDesign.css';

const APP = 'VibeDB';
const RULER = 18;
const BAR = 17;
const PER_INCH = 1440;
/** A section id: a form's SectionKind, or a report's ('groupHeader0' ...). */
type SectionKind = string;

/** What Form Design needs from the database. */
export interface FormDesignApi {
  /** Tables and saved queries (RecordSource, RowSource lists). */
  sources(): Promise<QuerySource[]>;
  /** The fields of a table or query (empty for anything else). */
  fields(source: string): Promise<DesignField[]>;
  /** The stored JSON of a form, or null. */
  load(name: string): Promise<string | null>;
  save(name: string, json: string): Promise<void>;
  formNames(): Promise<string[]>;
  /** Relationships as [primary table, field, related table, field] (subform link guesses). */
  relationships?(): Promise<[string, string, string, string][]>;
}

/** The form's module on the code side (src/vba/vbaWorkspace.ts). */
export interface FormCodeLink {
  /** Opens Form_<name> in a code window (from `code` when it is not open yet), on the handler `proc` (made if missing). */
  open(formName: string, code: string, proc?: { name: string; params: string }): void;
  /** The module text as a code window has it, or null when the module was never opened. */
  live(formName: string): string | null;
  /** The form was saved with this module text. */
  saved(formName: string, code: string): void;
}

export interface FormDesignOptions {
  mdiHost: HTMLElement;
  api: FormDesignApi;
  /** The saved form to edit; null for a new one. */
  name: string | null;
  /** The design of a new form (AutoForm); default a blank form. */
  initial?: FormDef;
  /** The name a new form proposes when saved. */
  defaultName?: string;
  offset: number;
  code?: FormCodeLink;
  /** Form View: true when the shell could open it (after a save). */
  formView?(name: string): boolean;
  /** The Query Builder behind RecordSource / RowSource: Query Design on `sql`; the SQL applied, or null. */
  queryBuilder?(sql: string): Promise<string | null>;
  /** Opens a saved query in Query Design. */
  openQuery?(name: string): void;
  /** Form Design (default) or Report Design. */
  flavor?: DesignFlavor;
  /** Report Design: the View menu's own entries (Sorting and Grouping ...), given the window. */
  viewItems?(d: FormDesign): PopupItem[];
  onSaved(name: string): void;
  onError(e: unknown): void;
}

export interface FormDesign {
  win: MdiWindow;
  readonly name: string | null;
  readonly dirty: boolean;
  readonly def: FormDef;
  save(): Promise<boolean>;
  select(ids: string[], add?: boolean): void;
  /** View > Tab Order. */
  tabOrder(): Promise<void>;
  /** The right-click menu for the current selection. */
  contextItems(): PopupItem[];
  /** Asks to save unsaved changes (Yes saves, No discards); false when the user cancelled or saving failed. */
  confirmClose(): Promise<boolean>;
  /** The module was saved from a code window: the designer keeps that text. */
  codeChanged(code: string): void;
  /** The form was renamed in the Database Window. */
  renamed(name: string): void;
  /** Removes the palettes (the window closes without the save prompt). */
  dispose(): void;
  /** Runs a change to the design as one undo step (redrawn, dirty). */
  change(fn: () => void): void;
  /** The record source's fields (Field List). */
  readonly fieldNames: string[];
  render(): void;
  /** Re-reads the record source's fields. */
  loadFields(): Promise<void>;
  /** View > header/footer pair: on, or off (deleting its controls after asking). */
  toggleSections(ids: string[]): Promise<void>;
}

export async function openFormDesign(o: FormDesignOptions): Promise<FormDesign> {
  const f = o.flavor ?? FORM_FLAVOR;
  let def: FormDef;
  if (o.name) {
    const json = await o.api.load(o.name);
    if (json === null) throw new Error(`The ${f.noun.toLowerCase()} '${o.name}' does not exist.`);
    def = f.parse(json);
  } else {
    def = o.initial ? f.parse(f.serialize(o.initial)) : f.blank();
  }
  const v = new FormDesignView(o, def);
  await v.loadFields();
  if (o.initial && !o.name) v.markDirty();
  return v;
}

/** The designer's clipboard, shared by every Form Design window. */
let clipboard: ControlClip | null = null;

const TYPE_LABEL: Record<FormControlType, string> = {
  Label: 'Label', TextBox: 'Text Box', ComboBox: 'Combo Box', ListBox: 'List Box', CheckBox: 'Check Box', OptionButton: 'Option Button',
  ToggleButton: 'Toggle Button', OptionGroup: 'Option Group', CommandButton: 'Command Button', Image: 'Image', Line: 'Line',
  Rectangle: 'Rectangle', Subform: 'Subform/Subreport', TabControl: 'Tab Control', Page: 'Page', PageBreak: 'Page Break',
};

const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const FONT_TYPES: ReadonlySet<FormControlType> = new Set<FormControlType>(['Label', 'TextBox', 'ComboBox', 'ListBox', 'CommandButton', 'ToggleButton', 'TabControl']);
const CHOICES: ReadonlySet<FormControlType> = new Set<FormControlType>(['OptionButton', 'CheckBox', 'ToggleButton']);

class FormDesignView implements FormDesign {
  readonly win: MdiWindow;
  def: FormDef;
  name: string | null;
  private readonly doc: Document;
  private dirtyFlag = false;
  private closing = false;
  private readonly undo = new UndoStack();
  private sel = new Set<string>();
  private selSection: SectionKind | null = null;
  private showGrid = true;
  private showRuler = true;
  private snapOn = true;
  private fields: DesignField[] = [];
  private sources: QuerySource[] = [];
  private pasteCount = 0;
  /** The page each Tab Control shows in design (tab id → page id). */
  private readonly activePage = new Map<string, string>();
  private readonly scroll: HTMLElement;
  private readonly canvas: HTMLElement;
  private readonly sectionEls = new Map<SectionKind, HTMLElement>();
  readonly toolbox: Toolbox;
  readonly fieldList: FieldList;
  readonly sheet: PropertySheet;
  private readonly observer: MutationObserver | null = null;
  private readonly f: DesignFlavor;
  private readonly noun: string;

  constructor(private readonly o: FormDesignOptions, def: FormDef) {
    this.f = o.flavor ?? FORM_FLAVOR;
    this.noun = this.f.noun;
    this.doc = o.mdiHost.ownerDocument;
    this.def = def;
    this.name = o.name;
    const x = 20 + o.offset * 22, y = 20 + o.offset * 22;
    this.win = createMdiWindow(o.mdiHost, { title: '', icon: iconUrl(FD_ICONS.window), x, y, width: 640, height: 440, resizable: true });
    this.win.onClose = () => this.onClose();

    const hostW = o.mdiHost.clientWidth || 1000;
    const right = Math.max(x + 650, 0);
    const tbX = right + 60 < hostW ? right : Math.max(0, hostW - 60);
    this.toolbox = new Toolbox(o.mdiHost, tbX, y, this.noun === 'Report' ? { Subform: 'Subreport' } : undefined);
    this.fieldList = new FieldList(o.mdiHost, tbX, y + 360, { drop: (f, cx, cy) => this.dropFields(f, cx, cy) });
    this.sheet = new PropertySheet(o.mdiHost, Math.max(0, Math.min(hostW - 285, tbX + 70)), y, {
      form: () => this.def,
      target: () => this.target(),
      objects: () => this.objectList(),
      currentObject: () => this.currentObjectKey(),
      selectObject: k => this.selectObject(k),
      caption: () => this.targetCaption(),
      sources: async () => (await this.loadSources()).map(s => s.name),
      fieldNames: () => this.fields.map(f => f.name),
      write: (d, t) => this.writeProp(d, t),
      defs: (d, t) => this.f.propDefs(d, t),
      read: (d, t, p) => this.f.readProp(d, t, p),
      build: d => this.fire(this.buildEvent(d)),
      buildProp: d => this.fire(this.buildProp(d)),
      refuse: m => messageBox98(this.doc, { prompt: m, title: APP, buttons: 48 }).then(() => undefined),
    });
    this.toolbox.show(true);

    this.scroll = h('div', { class: 'fd-scroll', tabindex: '0' });
    this.canvas = h('div', { class: 'fd-canvas' });
    this.scroll.append(this.canvas);
    this.scroll.addEventListener('mousedown', e => { if (e.target === this.scroll || e.target === this.canvas) this.selectForm(); this.scroll.focus({ preventScroll: true }); });
    this.win.body.classList.add('fd');
    this.win.body.append(this.menuStrip(), this.toolbar(), this.scroll);
    this.win.el.addEventListener('keydown', e => this.onKey(e));

    if (typeof MutationObserver !== 'undefined') {
      this.observer = new MutationObserver(() => this.syncPalettes());
      this.observer.observe(this.win.el, { attributes: true, attributeFilter: ['class'] });
    }
    this.syncPalettes();
    this.render();
    // keys (F4, Delete, Ctrl+S ...) reach the designer while its window is active
    this.win.el.addEventListener('mdiactivate', () => { if (!this.win.el.contains(this.doc.activeElement)) this.scroll.focus({ preventScroll: true }); });
    this.scroll.focus({ preventScroll: true });
  }

  get dirty(): boolean { return this.dirtyFlag; }
  get fieldNames(): string[] { return this.fields.map(f => f.name); }
  markDirty(): void { this.dirtyFlag = true; this.syncTitle(); }

  private fire(p: Promise<unknown>): void { p.catch(e => this.o.onError(e)); }

  private syncPalettes(): void {
    if (!this.win.el.isConnected) return;
    const on = this.win.el.classList.contains('active');
    for (const p of [this.toolbox, this.fieldList, this.sheet]) p.setActive(on);
    if (on) this.sheet.refresh();
  }

  private syncTitle(): void {
    this.win.setTitle(`${this.name ?? this.o.defaultName ?? `${this.noun}1`} : ${this.noun}`);
  }

  // -- data ------------------------------------------------------------------------------------------------------------

  private async loadSources(): Promise<QuerySource[]> {
    this.sources = await this.o.api.sources().catch(() => this.sources);
    return this.sources;
  }

  /** Reads the fields of the record source (Field List, ControlSource list). */
  async loadFields(): Promise<void> {
    const rs = this.def.props.RecordSource.trim();
    this.fields = rs && !/^\s*select\b/i.test(rs) ? await this.o.api.fields(rs).catch(() => []) : [];
    this.fieldList.setFields(rs, this.fields);
    if (rs && !this.fieldList.wanted && this.fields.length) this.fieldList.show(true);
    this.sheet.refresh();
  }

  // -- changes and undo ------------------------------------------------------------------------------------------------

  /** Runs a change to the form: one undo step, dirty, redrawn. */
  change(fn: () => void): void {
    const before = JSON.stringify(this.def);
    fn();
    if (JSON.stringify(this.def) === before) { this.render(); return; }
    this.undo.pushJson(before);
    this.markDirty();
    this.render();
  }

  undoLast(): void {
    const prev = this.undo.pop();
    if (!prev) return;
    const rsBefore = this.def.props.RecordSource;
    this.def = prev;
    for (const id of [...this.sel]) if (!byId(this.def, id)) this.sel.delete(id);
    this.markDirty();
    this.render();
    if (rsBefore !== this.def.props.RecordSource) this.fire(this.loadFields());
  }

  private async writeProp(d: PropDef, text: string): Promise<string | null> {
    const before = JSON.stringify(this.def);
    const rsBefore = this.def.props.RecordSource;
    const problem = this.f.writeProp(this.def, this.target(), d, text);
    if (problem) return problem;
    if (JSON.stringify(this.def) !== before) {
      this.undo.pushJson(before);
      this.markDirty();
      this.render();
    }
    if (rsBefore !== this.def.props.RecordSource) await this.loadFields();
    const t = this.target();
    const sc = t.kind === 'controls' && t.ids.length === 1 ? byId(this.def, t.ids[0]) : undefined;
    const m = d.name === 'SourceObject' ? /^(Form|Report|Table|Query)\.(.+)$/i.exec(text.trim()) : null;
    if (sc && m && sc.type === 'Subform' && !prop(sc, 'LinkMasterFields') && !prop(sc, 'LinkChildFields')) {
      await this.setSubformSource(sc, (m[1][0].toUpperCase() + m[1].slice(1).toLowerCase()) as 'Form', m[2]);
    }
    return null;
  }

  // -- selection -------------------------------------------------------------------------------------------------------

  target(): Target {
    if (this.sel.size) return { kind: 'controls', ids: [...this.sel] };
    if (this.selSection) return { kind: 'section', section: this.selSection };
    return { kind: 'form' };
  }

  get selection(): string[] { return [...this.sel]; }

  select(ids: string[], add = false): void {
    if (!add) this.sel.clear();
    for (const id of ids) {
      this.sel.add(id);
      // selecting something on (or being) a page brings that page to the front
      for (let c = byId(this.def, id); c; c = c.parentId ? byId(this.def, c.parentId) : undefined) {
        if (c.type === 'Page' && c.parentId) this.activePage.set(c.parentId, c.id);
      }
    }
    if (this.sel.size) this.selSection = null;
    this.render();
  }

  private selectForm(): void {
    this.sel.clear();
    this.selSection = null;
    this.render();
  }

  private selectSection(kind: SectionKind): void {
    this.sel.clear();
    this.selSection = kind;
    this.render();
  }

  private objectList(): { label: string; key: string }[] {
    const out = [{ label: this.noun, key: 'form' }];
    for (const id of this.f.sectionIds(this.def)) if (section(this.def, id)?.enabled) out.push({ label: this.f.sectionObject(this.def, id), key: `section:${id}` });
    const cs = [...this.def.controls].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    for (const c of cs) out.push({ label: c.name, key: `ctl:${c.id}` });
    return out;
  }

  private currentObjectKey(): string {
    const t = this.target();
    if (t.kind === 'form') return 'form';
    if (t.kind === 'section') return `section:${t.section}`;
    return t.ids.length === 1 ? `ctl:${t.ids[0]}` : '';
  }

  private selectObject(key: string): void {
    if (key === 'form') this.selectForm();
    else if (key.startsWith('section:')) this.selectSection(key.slice(8) as SectionKind);
    else this.select([key.slice(4)]);
  }

  private targetCaption(): string {
    const t = this.target();
    if (t.kind === 'form') return this.noun;
    if (t.kind === 'section') return `Section: ${this.f.sectionObject(this.def, t.section)}`;
    if (t.ids.length > 1) return 'Multiple selection';
    const c = byId(this.def, t.ids[0]);
    return c ? `${this.noun === 'Report' && c.type === 'Subform' ? 'Subreport' : TYPE_LABEL[c.type]}: ${c.name}` : this.noun;
  }

  // -- drawing ---------------------------------------------------------------------------------------------------------

  render(): void {
    this.syncTitle();
    const W = px(this.def.props.Width);
    this.canvas.style.minWidth = `${(this.showRuler ? RULER : 0) + W + 240}px`;
    this.canvas.classList.toggle('fd-no-ruler', !this.showRuler);
    const nodes: HTMLElement[] = [];
    if (this.showRuler) {
      const corner = h('div', { class: 'fd-corner', title: `${this.noun} selector` }, h('span', { class: `fd-form-selector${this.target().kind === 'form' ? ' on' : ''}` }));
      corner.addEventListener('contextmenu', e => { e.preventDefault(); e.stopPropagation(); this.selectForm(); popupMenu(this.doc, e.clientX, e.clientY, this.contextItems()); });
      corner.addEventListener('mousedown', e => { e.stopPropagation(); this.selectForm(); this.scroll.focus({ preventScroll: true }); });
      nodes.push(h('div', { class: 'fd-hrow' }, corner, this.ruler('h', W)));
    }
    this.sectionEls.clear();
    const hidden = hiddenByPages(this.def, this.activePage);
    for (const kind of this.f.sectionIds(this.def)) {
      const s = section(this.def, kind);
      if (!s?.enabled) continue;
      const bar = h('div', { class: `fd-bar${this.selSection === kind ? ' on' : ''}`, dataset: { section: kind } },
        h('span', { class: 'fd-bar-label' }, h('span', { class: 'fd-bar-glyph' }), this.f.sectionCaption(this.def, kind)));
      bar.addEventListener('contextmenu', e => { e.preventDefault(); e.stopPropagation(); this.selectSection(kind); popupMenu(this.doc, e.clientX, e.clientY, this.contextItems()); });
      bar.addEventListener('mousedown', e => { e.stopPropagation(); this.selectSection(kind); this.scroll.focus({ preventScroll: true }); });
      const H = px(s.height);
      const sec = h('div', { class: `fd-section${this.showGrid ? ' fd-grid' : ''}`, dataset: { section: kind }, style: { width: `${W}px`, height: `${H}px`, backgroundColor: cssColor(s.backColor, '#c0c0c0') } });
      for (const c of this.def.controls) if (c.section === kind && c.type !== 'Page' && !hidden.has(c.id)) sec.append(this.controlEl(c));
      const sizerH = h('div', { class: 'fd-sizer-h', title: 'Drag to change the section height' });
      sizerH.addEventListener('mousedown', e => this.dragSectionHeight(e, kind));
      const sizerW = h('div', { class: 'fd-sizer-w', title: `Drag to change the ${this.noun.toLowerCase()} width` });
      sizerW.addEventListener('mousedown', e => this.dragFormWidth(e));
      sec.append(sizerH, sizerW);
      sec.addEventListener('mousedown', e => this.onSectionDown(e, kind));
      sec.addEventListener('contextmenu', e => this.onContextMenu(e, kind));
      sec.addEventListener('vdb-drop', e => this.onObjectDrop(e as CustomEvent, kind));
      sec.addEventListener('dblclick', e => {
        const id = (e.target as HTMLElement).closest<HTMLElement>('.fd-ctl')?.dataset.id;
        const c = id ? byId(this.def, id) : undefined;
        if (c && (c.type === 'Label' || c.type === 'CommandButton' || c.type === 'ToggleButton')) this.editCaption(c.id, false);
        else if (c || !id) { this.sheet.show(true); this.sheet.refresh(true); }
      });
      this.sectionEls.set(kind, sec);
      const row = h('div', { class: 'fd-row' }, ...(this.showRuler ? [this.ruler('v', H)] : []), sec);
      nodes.push(bar, row);
    }
    // the bottom edge of the last section
    nodes.push(h('div', { class: 'fd-end' }));
    this.canvas.replaceChildren(...nodes);
    this.sheet.refresh();
  }

  private ruler(dir: 'h' | 'v', lengthPx: number): HTMLElement {
    const el = h('div', { class: `fd-ruler fd-ruler-${dir}`, style: dir === 'h' ? { width: `${lengthPx}px` } : { height: `${lengthPx}px` } });
    const inch = PER_INCH / TWIPS_PER_PX;
    for (let i = 1; i * inch < lengthPx; i++) {
      el.append(h('span', { class: 'fd-ruler-num', style: dir === 'h' ? { left: `${i * inch}px` } : { top: `${i * inch}px` } }, String(i)));
    }
    return el;
  }

  private controlEl(c: FormControl): HTMLElement {
    const el = h('div', { class: `fd-ctl fd-ctl-${c.type}`, dataset: { id: c.id, name: c.name } });
    el.style.left = `${px(c.left)}px`;
    el.style.top = `${px(c.top)}px`;
    el.style.width = `${Math.max(px(c.width), c.type === 'Line' ? 0 : 1)}px`;
    el.style.height = `${Math.max(px(c.height), c.type === 'Line' ? 0 : 1)}px`;
    if (prop(c, 'Visible') === false) el.classList.add('fd-hidden');
    el.append(controlBody(c, this.def, c.type === 'TabControl' ? shownPage(this.def, c.id, this.activePage)?.id : undefined));
    const selected = this.sel.has(c.id);
    const partner = !selected && ((c.attachedTo && this.sel.has(c.attachedTo)) || [...this.sel].some(id => byId(this.def, id)?.attachedTo === c.id));
    if (selected) {
      el.classList.add('selected');
      for (const hd of HANDLES) el.append(h('span', { class: `fd-handle fd-h-${hd}${hd === 'nw' ? ' fd-move' : ''}`, dataset: { handle: hd } }));
    } else if (partner) {
      el.append(h('span', { class: 'fd-handle fd-h-nw fd-move', dataset: { handle: 'nw' } }));
    }
    return el;
  }

  // -- mouse -----------------------------------------------------------------------------------------------------------

  /** Pointer position in twips relative to a section. */
  private at(e: MouseEvent, kind: SectionKind): { x: number; y: number } {
    const r = this.sectionEls.get(kind)!.getBoundingClientRect();
    return { x: Math.round((e.clientX - r.left) * TWIPS_PER_PX), y: Math.round((e.clientY - r.top) * TWIPS_PER_PX) };
  }

  private track(e: MouseEvent, move: (dx: number, dy: number, ev: MouseEvent) => void, up?: (dx: number, dy: number, ev: MouseEvent) => void): void {
    const sx = e.clientX, sy = e.clientY;
    const onMove = (ev: MouseEvent) => move((ev.clientX - sx) * TWIPS_PER_PX, (ev.clientY - sy) * TWIPS_PER_PX, ev);
    const onUp = (ev: MouseEvent) => {
      this.doc.removeEventListener('mousemove', onMove, true);
      this.doc.removeEventListener('mouseup', onUp, true);
      up?.((ev.clientX - sx) * TWIPS_PER_PX, (ev.clientY - sy) * TWIPS_PER_PX, ev);
    };
    this.doc.addEventListener('mousemove', onMove, true);
    this.doc.addEventListener('mouseup', onUp, true);
  }

  private snapV(v: number): number { return this.snapOn ? snap(v) : v; }

  private onSectionDown(e: MouseEvent, kind: SectionKind): void {
    if (e.button !== 0) return;
    const t = e.target as HTMLElement;
    if (t.closest('.fd-sizer-h, .fd-sizer-w')) return;
    e.preventDefault();
    e.stopPropagation();
    this.scroll.focus({ preventScroll: true });
    const tool = this.toolbox.current;
    if (tool !== 'pointer') { this.drawControl(e, kind, tool); return; }
    const tabEl = t.closest<HTMLElement>('.fd-tab');
    if (tabEl?.dataset.page) { this.select([tabEl.dataset.page]); return; }
    const ctlEl = t.closest<HTMLElement>('.fd-ctl');
    const handle = t.closest<HTMLElement>('.fd-handle')?.dataset.handle as Handle | undefined;
    const id = ctlEl?.dataset.id;
    if (id && handle) {
      if (handle === 'nw') this.dragMove(e, [id], kind);
      else this.dragResize(e, id, handle);
      return;
    }
    if (id) {
      if (e.shiftKey || e.ctrlKey) {
        if (this.sel.has(id)) { this.sel.delete(id); this.render(); return; }
        this.select([id], true);
      } else if (!this.sel.has(id)) {
        this.select([id]);
      }
      this.dragMove(e, moveSet(this.def, this.sel), kind);
      return;
    }
    this.rubberBand(e, kind);
  }

  /** Moves controls with the mouse (snapping the first one's corner to the grid); drops them into another section. */
  private dragMove(e: MouseEvent, ids: string[], kind: SectionKind): void {
    const before = JSON.stringify(this.def);
    const start = new Map(ids.map(id => { const c = byId(this.def, id)!; return [id, { left: c.left, top: c.top }]; }));
    const lead = byId(this.def, ids[0]);
    if (!lead) return;
    let moved = false;
    const apply = (dx: number, dy: number) => {
      const s0 = start.get(lead.id)!;
      const ddx = this.snapV(s0.left + dx) - s0.left, ddy = this.snapV(s0.top + dy) - s0.top;
      for (const [id, p] of start) { const c = byId(this.def, id)!; c.left = p.left; c.top = p.top; }
      moveControls(this.def, ids, ddx, ddy);
    };
    this.track(e, (dx, dy) => {
      if (!moved && Math.abs(dx) + Math.abs(dy) < TWIPS_PER_PX * 3) return;
      moved = true;
      apply(dx, dy);
      this.render();
    }, (dx, dy, ev) => {
      if (!moved) return;
      apply(dx, dy);
      this.dropIntoSection(ids, kind, ev);
      assignPages(this.def, ids, this.activePage);
      growToFit(this.def, byId(this.def, lead.id)!.section);
      if (JSON.stringify(this.def) !== before) { this.undo.pushJson(before); this.markDirty(); }
      this.render();
    });
  }

  /** After a move: when the pointer is over another section, the controls go there (keeping their place under it). */
  private dropIntoSection(ids: string[], from: SectionKind, ev: MouseEvent): void {
    let to: SectionKind | null = null;
    for (const [k, el] of this.sectionEls) {
      const r = el.getBoundingClientRect();
      if (r.height && ev.clientY >= r.top && ev.clientY < r.bottom + 6) to = k;
    }
    if (!to || to === from) return;
    const fromTop = this.sectionEls.get(from)!.getBoundingClientRect().top;
    const toTop = this.sectionEls.get(to)!.getBoundingClientRect().top;
    const dy = Math.round((fromTop - toTop) * TWIPS_PER_PX);
    moveControls(this.def, ids, 0, dy, to);
    for (const id of ids) { const c = byId(this.def, id)!; c.top = Math.max(0, this.snapV(c.top)); }
  }

  private dragResize(e: MouseEvent, id: string, handle: Handle): void {
    const c = byId(this.def, id);
    if (!c) return;
    const before = JSON.stringify(this.def);
    const r0: Rect = { left: c.left, top: c.top, width: c.width, height: c.height };
    this.track(e, (dx, dy) => {
      Object.assign(c, resizeRect(r0, handle, dx, dy, this.snapOn ? GRID : 0));
      this.render();
    }, () => {
      growToFit(this.def, c.section);
      if (JSON.stringify(this.def) !== before) { this.undo.pushJson(before); this.markDirty(); }
      this.render();
    });
  }

  private rubberBand(e: MouseEvent, kind: SectionKind): void {
    const p0 = this.at(e, kind);
    const add = e.shiftKey || e.ctrlKey;
    const before = new Set(add ? this.sel : []);
    if (!add) { this.sel.clear(); }
    this.selSection = kind;
    this.render();
    const band = h('div', { class: 'fd-band' });
    this.sectionEls.get(kind)!.append(band);
    let moved = false;
    let rect: Rect = { left: p0.x, top: p0.y, width: 0, height: 0 };
    this.track(e, (dx, dy) => {
      moved = true;
      rect = { left: Math.min(p0.x, p0.x + dx), top: Math.min(p0.y, p0.y + dy), width: Math.abs(dx), height: Math.abs(dy) };
      Object.assign(band.style, { left: `${px(rect.left)}px`, top: `${px(rect.top)}px`, width: `${px(rect.width)}px`, height: `${px(rect.height)}px` });
      if (!band.isConnected) this.sectionEls.get(kind)?.append(band);
    }, () => {
      band.remove();
      if (!moved) { this.selectSection(kind); return; }
      const hid = hiddenByPages(this.def, this.activePage);
      const hit = this.def.controls.filter(c => c.section === kind && c.type !== 'Page' && !hid.has(c.id) && intersects(rect, c)).map(c => c.id);
      this.sel = new Set([...before, ...hit]);
      if (this.sel.size) this.selSection = null;
      this.render();
    });
  }

  /** Draws a control with the current tool: drag a rectangle, or click for the default size. */
  private drawControl(e: MouseEvent, kind: SectionKind, tool: FormControlType): void {
    const p0 = this.at(e, kind);
    const band = h('div', { class: 'fd-band' });
    this.sectionEls.get(kind)!.append(band);
    this.track(e, (dx, dy) => {
      Object.assign(band.style, {
        left: `${px(Math.min(p0.x, p0.x + dx))}px`, top: `${px(Math.min(p0.y, p0.y + dy))}px`, width: `${px(Math.abs(dx))}px`, height: `${px(Math.abs(dy))}px`,
      });
      if (!band.isConnected) this.sectionEls.get(kind)?.append(band);
    }, (dx, dy) => {
      band.remove();
      const dragged = Math.abs(dx) > GRID || Math.abs(dy) > GRID;
      let r: Rect;
      let slant = false;
      if (dragged) {
        const x1 = this.snapV(p0.x), y1 = this.snapV(p0.y), x2 = this.snapV(p0.x + dx), y2 = this.snapV(p0.y + dy);
        r = { left: Math.min(x1, x2), top: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
        slant = tool === 'Line' && (x2 - x1) * (y2 - y1) < 0;
      } else {
        r = { left: this.snapV(p0.x), top: this.snapV(p0.y), ...DEFAULT_SIZE[tool] };
      }
      const c = this.createControl(tool, kind, r, slant);
      this.toolbox.drawn();
      if (tool === 'Label') this.editCaption(c.id, true);
      if (tool === 'Subform') this.fire(this.askSubform(c));
    });
  }

  /** Adds a control as drawn (with its label, option-group membership, tab pages). Public for tests. */
  createControl(type: FormControlType, kind: SectionKind, r: Rect, slant = false): FormControl {
    let made: FormControl[] = [];
    this.change(() => {
      const group = CHOICES.has(type)
        ? this.def.controls.find(g => g.type === 'OptionGroup' && g.section === kind && inside(r, g))
        : undefined;
      made = addControl(this.def, type, kind, r);
      for (const m of made) this.f.decorate?.(m);
      const c = made[0];
      if (type === 'Line' && slant) c.props['LineSlant'] = true;
      if (type === 'OptionGroup') { const l = labelOf(this.def, c.id); if (l) l.props['Caption'] = c.name; }
      if (group) {
        c.parentId = group.id;
        const siblings = this.def.controls.filter(k => k.parentId === group.id && k !== c);
        c.props['OptionValue'] = Math.max(0, ...siblings.map(k => Number(prop(k, 'OptionValue') ?? 0))) + 1;
        const l = labelOf(this.def, c.id);
        if (l) l.props['Caption'] = `Option${c.props['OptionValue']}`;
      }
      if (!group) assignPages(this.def, [c.id], this.activePage);
      if (type === 'TabControl') {
        for (let i = 0; i < 2; i++) {
          const name = nextControlName(this.def, 'Page');
          this.def.controls.push({
            id: `${c.id}p${i}`, name, type: 'Page', section: kind as FormControl['section'], parentId: c.id,
            left: c.left + 60, top: c.top + 360, width: Math.max(0, c.width - 120), height: Math.max(0, c.height - 420),
            props: { Caption: name, PageIndex: i },
          });
        }
      }
      growToFit(this.def, kind);
      this.sel = new Set([c.id]);
      this.selSection = null;
    });
    return made[0];
  }

  /** Types the caption of a label or button in place (a new label that stays empty is removed again). */
  editCaption(id: string, fresh: boolean): void {
    const c = byId(this.def, id);
    const el = this.canvas.querySelector<HTMLElement>(`.fd-ctl[data-id="${id}"]`);
    if (!c || !el) return;
    const input = h('input', { type: 'text', class: 'fd-inline', value: fresh ? '' : String(prop(c, 'Caption') ?? '') }) as HTMLInputElement;
    el.append(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (keep: boolean) => {
      if (done) return;
      done = true;
      const text = input.value;
      input.remove();
      if (fresh && (!keep || !text.trim())) {
        // the label was never given a caption: it goes, and so does its undo step
        this.def.controls = this.def.controls.filter(k => k.id !== id);
        this.sel.delete(id);
        this.undoDiscard();
        this.render();
        return;
      }
      if (!keep || text === prop(c, 'Caption')) { this.render(); return; }
      this.change(() => {
        c.props['Caption'] = text;
        if (c.type === 'Label') c.width = Math.max(c.width, textWidth(text));
      });
      this.scroll.focus({ preventScroll: true });
    };
    input.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('mousedown', e => e.stopPropagation());
    input.addEventListener('blur', () => finish(true));
  }

  /** Drops the last undo step (a change that was taken back by itself). */
  private undoDiscard(): void {
    this.undo.pop();
  }

  private dragSectionHeight(e: MouseEvent, kind: SectionKind): void {
    e.preventDefault();
    e.stopPropagation();
    const s = section(this.def, kind);
    const before = JSON.stringify(this.def);
    const h0 = s.height;
    const need = Math.max(0, ...this.def.controls.filter(c => c.section === kind).map(c => c.top + c.height));
    this.track(e, (_dx, dy) => { s.height = Math.max(need, this.snapV(h0 + dy)); this.render(); }, () => {
      if (JSON.stringify(this.def) !== before) { this.undo.pushJson(before); this.markDirty(); }
      this.render();
    });
  }

  private dragFormWidth(e: MouseEvent): void {
    e.preventDefault();
    e.stopPropagation();
    const before = JSON.stringify(this.def);
    const w0 = this.def.props.Width;
    const need = Math.max(0, ...this.def.controls.map(c => c.left + c.width));
    this.track(e, dx => { this.def.props.Width = Math.min(31680, Math.max(need, GRID, this.snapV(w0 + dx))); this.render(); }, () => {
      if (JSON.stringify(this.def) !== before) { this.undo.pushJson(before); this.markDirty(); }
      this.render();
    });
  }

  /** Field List drop at a point of the page. */
  private dropFields(fields: DesignField[], clientX: number, clientY: number): void {
    const el = this.doc.elementFromPoint?.(clientX, clientY)?.closest<HTMLElement>('.fd-section');
    const kind = el?.dataset.section as SectionKind | undefined;
    if (!el || !kind || this.sectionEls.get(kind) !== el) return;
    const r = el.getBoundingClientRect();
    this.addFields(fields.map(f => f.name), kind, Math.round((clientX - r.left) * TWIPS_PER_PX), Math.round((clientY - r.top) * TWIPS_PER_PX));
  }

  /** Bound controls for fields of the record source, the first at (left, top) (the control's corner, as dropped). */
  addFields(names: string[], kind: SectionKind, left: number, top: number): FormControl[] {
    const fields = names.map(n => this.fields.find(f => f.name.toLowerCase() === n.toLowerCase()) ?? { name: n });
    let made: FormControl[] = [];
    this.change(() => {
      made = addFieldControls(this.def, kind, fields, this.snapV(left), this.snapV(top));
      for (const m of made) this.f.decorate?.(m);
      assignPages(this.def, made.map(c => c.id), this.activePage);
      this.sel = new Set(made.filter(c => !c.attachedTo).map(c => c.id));
      this.selSection = null;
    });
    return made;
  }

  // -- keyboard and commands -------------------------------------------------------------------------------------------

  private onKey(e: KeyboardEvent): void {
    const t = e.target as HTMLElement;
    if (t.closest('input, textarea, select, .cb98')) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    const run = (fn: () => void) => { e.preventDefault(); e.stopPropagation(); fn(); };
    if (ctrl && k === 's') return run(() => this.fire(this.save()));
    if (ctrl && k === 'z') return run(() => this.undoLast());
    if (ctrl && k === 'c') return run(() => this.copy());
    if (ctrl && k === 'x') return run(() => this.cut());
    if (ctrl && k === 'v') return run(() => this.paste());
    if (ctrl && k === 'd') return run(() => this.duplicate());
    if (ctrl && k === 'a') return run(() => this.selectAll());
    if (e.key === 'F4') return run(() => this.toggleProperties());
    if (e.key === 'F7' && !ctrl) return run(() => this.fire(this.viewCode()));
    if (e.key === 'Delete' || e.key === 'Backspace') return run(() => this.deleteSelection());
    if (e.key === 'Escape') return run(() => { this.toolbox.pick('pointer'); this.selectForm(); });
    const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const a = arrows[e.key];
    if (a && this.sel.size) {
      const step = ctrl ? TWIPS_PER_PX : GRID;
      return run(() => this.change(() => {
        const ids = e.shiftKey ? [...this.sel] : moveSet(this.def, this.sel);
        nudge(this.def, ids, a[0] * step, a[1] * step, e.shiftKey);
      }));
    }
  }

  private selectAll(): void {
    const hid = hiddenByPages(this.def, this.activePage);
    this.select(this.def.controls.filter(c => c.type !== 'Page' && !hid.has(c.id)).map(c => c.id));
  }

  deleteSelection(): void {
    if (!this.sel.size) return;
    this.change(() => {
      const pages = [...this.sel].filter(id => byId(this.def, id)?.type === 'Page');
      for (const id of pages) deletePage(this.def, id);
      deleteControls(this.def, [...this.sel].filter(id => !pages.includes(id)));
      this.sel.clear();
    });
  }

  copy(): void {
    if (!this.sel.size) return;
    clipboard = copyControls(this.def, [...this.sel]);
    this.pasteCount = 0;
  }

  cut(): void { this.copy(); this.deleteSelection(); }

  paste(): void {
    if (!clipboard?.controls.length) return;
    const clip = clipboard;
    const first = this.sel.size ? byId(this.def, [...this.sel][0]) : undefined;
    const kind = first?.section ?? this.selSection ?? 'detail';
    // pasting over the originals offsets each paste a little further
    const lead = clip.controls[0];
    const overlaps = this.def.controls.some(c => c.section === kind && c.left === lead.left && c.top === lead.top);
    const off = overlaps ? GRID * 2 * ++this.pasteCount : 0;
    this.change(() => {
      const made = pasteControls(this.def, clip, kind, off, off);
      assignPages(this.def, made.map(c => c.id), this.activePage);
      this.sel = new Set(made.filter(c => !c.attachedTo || !made.some(m => m.id === c.attachedTo)).map(c => c.id));
      this.selSection = null;
    });
  }

  duplicate(): void {
    if (!this.sel.size) return;
    const clip = copyControls(this.def, [...this.sel]);
    const kind = byId(this.def, [...this.sel][0])!.section;
    const height = Math.max(...clip.controls.map(c => c.top + c.height)) - Math.min(...clip.controls.map(c => c.top));
    this.change(() => {
      const made = pasteControls(this.def, clip, kind, 0, height + GRID);
      assignPages(this.def, made.map(c => c.id), this.activePage);
      this.sel = new Set(made.filter(c => !c.attachedTo || !made.some(m => m.id === c.attachedTo)).map(c => c.id));
    });
  }

  align(how: AlignHow): void { this.change(() => alignControls(this.def, [...this.sel], how)); }
  size(how: SizeHow): void { this.change(() => sizeControls(this.def, [...this.sel], how)); }
  zorder(where: 'front' | 'back'): void { this.change(() => reorder(this.def, moveSet(this.def, this.sel), where)); }

  toggleProperties(): void {
    this.sheet.toggle();
    this.sheet.refresh(true);
  }

  /** View > Form Header/Footer or Page Header/Footer. Turning a pair off deletes its controls (after asking). */
  async toggleSections(kinds: SectionKind[]): Promise<void> {
    const on = section(this.def, kinds[0]).enabled;
    if (on && this.def.controls.some(c => kinds.includes(c.section))) {
      const a = await messageBox98(this.doc, { prompt: 'The controls in these sections will be deleted. Do you want to continue?', title: APP, buttons: 4 + 48 });
      if (a !== vbYes) return;
    }
    this.change(() => {
      for (const k of kinds) section(this.def, k).enabled = !on;
      if (on) {
        this.def.controls = this.def.controls.filter(c => !kinds.includes(c.section));
        for (const id of [...this.sel]) if (!byId(this.def, id)) this.sel.delete(id);
        if (this.selSection && kinds.includes(this.selSection)) this.selSection = null;
      }
    });
  }

  // -- code ------------------------------------------------------------------------------------------------------------

  /** The form must exist as an object before its module can open: a new one is saved first. */
  private async ensureSaved(): Promise<boolean> {
    if (this.name) return true;
    const a = await messageBox98(this.doc, { prompt: `The ${this.noun.toLowerCase()} must be saved before you can work with its module. Save it now?`, title: APP, buttons: 1 + 48 });
    if (a === vbCancel) return false;
    return this.save();
  }

  async viewCode(): Promise<void> {
    if (!this.o.code) return;
    if (!(await this.ensureSaved())) return;
    if (!this.def.props.HasModule) this.change(() => { this.def.props.HasModule = true; });
    this.o.code.open(this.name!, this.def.code);
  }

  /** The ... button of an event property: [Event Procedure] and the handler in the form's module. */
  async buildEvent(d: PropDef): Promise<void> {
    const t = this.target();
    if (t.kind === 'controls' && t.ids.length !== 1) return;
    const object = t.kind === 'form' ? this.noun : t.kind === 'section' ? this.f.sectionObject(this.def, t.section) : byId(this.def, t.ids[0])?.name;
    const sig = this.f.eventSignature(d.name);
    if (!object || !sig) return;
    this.change(() => { this.f.writeProp(this.def, t, d, EVENT_PROCEDURE); });
    if (!this.o.code || !(await this.ensureSaved())) return;
    this.o.code.open(this.name!, this.def.code, { name: `${object.replace(/[^A-Za-z0-9_]/g, '_')}_${sig.event}`, params: sig.params });
  }

  /** The `...` of an expression, record source or colour property. */
  async buildProp(d: PropDef): Promise<void> {
    const kind = builderOf(d);
    const t = this.target();
    if (!kind || (t.kind === 'controls' && !t.ids.length)) return;
    const cur = this.f.readProp(this.def, t, d);
    let next: string | null = null;
    if (kind === 'color') {
      const c = await showColorDialog(this.doc, parseColor(cur) ?? 0);
      if (c !== null) next = String(c);
    } else if (kind === 'expression') {
      const r = await expressionBuilder(this.doc, { initial: cur || (d.name === 'ControlSource' ? '=' : ''), context: this.expressionContext() });
      if (r !== null) next = r === '=' ? '' : r;
    } else {
      next = await this.queryBuild(cur);
    }
    if (next === null) return;
    const problem = await this.writeProp(d, next);
    if (problem) await messageBox98(this.doc, { prompt: problem, title: APP, buttons: 48 });
    this.sheet.refresh(true);
  }

  expressionContext(): ExpressionContext {
    return {
      form: { name: this.name ?? this.o.defaultName ?? `${this.noun}1`, controls: this.def.controls.filter(c => !['Page', 'Line', 'PageBreak'].includes(c.type)).map(c => c.name) },
      sources: () => this.loadSources(),
      fields: async n => (await this.o.api.fields(n)).map(f => f.name),
    };
  }

  /** The Query Builder over the record/row source text `cur`; the SQL to store, or null (cancelled, or nothing to store). */
  private async queryBuild(cur: string): Promise<string | null> {
    if (!this.o.queryBuilder) return null;
    const text = cur.trim();
    let sql = text;
    if (text && !/^\s*select\b/i.test(text)) {
      const src = (await this.loadSources()).find(s => s.name.toLowerCase() === text.toLowerCase());
      if (src?.kind === 'query' && this.o.openQuery) {
        const a = await messageBox98(this.doc, { prompt: `'${src.name}' is a saved query. Do you want to open it in Query Design?\n\nYes: edit the saved query. No: build a new SQL statement based on it.`, title: APP, buttons: 3 + 32 });
        if (a === vbCancel) return null;
        if (a === vbYes) { this.o.openQuery(src.name); return null; }
      }
      sql = `SELECT [${src?.name ?? text}].* FROM [${src?.name ?? text}];`;
    }
    return this.o.queryBuilder(sql);
  }

  // -- tab order, tab pages, subforms, Change To -----------------------------------------------------------------------

  /** View > Tab Order: per section, drag rows or Auto Order; writes TabIndex. */
  async tabOrder(): Promise<void> {
    const first = this.selSection ?? (this.sel.size ? byId(this.def, [...this.sel][0])?.section : undefined) ?? 'detail';
    const kinds = this.f.sectionIds(this.def).filter(k => section(this.def, k)?.enabled);
    const r = await orderDialog(this.doc, {
      title: 'Tab Order', sections: kinds.map(k => ({ id: k, label: this.f.sectionCaption(this.def, k) })), first,
      items: k => tabOrderList(this.def, k as SectionKind).map(c => ({ id: c.id, label: c.name })),
      auto: k => autoTabOrder(this.def, k as SectionKind),
    });
    if (!r) return;
    this.change(() => { for (const ids of Object.values(r)) setTabOrder(this.def, ids); });
  }

  /** The Tab Control the selection is on (the control itself, or one of its pages). */
  private selectedTab(): FormControl | null {
    const c = this.sel.size === 1 ? byId(this.def, [...this.sel][0]) : undefined;
    if (!c) return null;
    if (c.type === 'TabControl') return c;
    return c.type === 'Page' && c.parentId ? byId(this.def, c.parentId) ?? null : null;
  }

  insertPage(): void {
    const tab = this.selectedTab();
    if (!tab) return;
    this.change(() => { const p = insertPage(this.def, tab.id); this.activePage.set(tab.id, p.id); this.sel = new Set([p.id]); });
  }

  deletePageOfSelection(): void {
    const tab = this.selectedTab();
    if (!tab) return;
    const sel = byId(this.def, [...this.sel][0]);
    const page = sel?.type === 'Page' ? sel : shownPage(this.def, tab.id, this.activePage);
    if (!page) return;
    this.change(() => { deletePage(this.def, page.id); this.activePage.delete(tab.id); this.sel = new Set([tab.id]); });
  }

  async pageOrder(): Promise<void> {
    const tab = this.selectedTab();
    if (!tab) return;
    const r = await orderDialog(this.doc, {
      title: 'Page Order', listLabel: 'Page Order:',
      items: () => tabPages(this.def, tab.id).map(p => ({ id: p.id, label: String(prop(p, 'Caption') || p.name) })),
    });
    if (r) this.change(() => setPageOrder(this.def, tab.id, r['']));
  }

  /** Change To: text box / label / combo / list box, or check box / option button / toggle button. */
  changeTo(to: FormControlType): void {
    this.change(() => changeType(this.def, [...this.sel], to));
  }

  /** Makes `c` a subform of `Form.name` (or Table./Query.), guessing the link fields. */
  async setSubformSource(c: FormControl, kind: 'Form' | 'Report' | 'Table' | 'Query', name: string): Promise<void> {
    const api = this.o.api;
    let childSource = name;
    if (kind === 'Form' || kind === 'Report') {
      const json = await api.load(name).catch(() => null);
      try { childSource = json ? this.f.parse(json).props.RecordSource : ''; } catch { childSource = ''; }
    }
    const childFields = childSource && !/^\s*select\b/i.test(childSource) ? await api.fields(childSource).catch(() => []) : [];
    const rels = (await api.relationships?.().catch(() => [])) ?? [];
    const master = { source: this.def.props.RecordSource, fields: this.fields };
    const g = childFields.length && master.fields.length ? guessLinks(master, { source: childSource, fields: childFields }, rels) : { master: '', child: '' };
    this.change(() => {
      c.props['SourceObject'] = `${kind}.${name}`;
      c.props['LinkMasterFields'] = g.master;
      c.props['LinkChildFields'] = g.child;
      const l = labelOf(this.def, c.id);
      if (l && /^Child\d*:?$/.test(String(l.props['Caption'] ?? ''))) l.props['Caption'] = name;
    });
  }

  private async askSubform(c: FormControl): Promise<void> {
    const names = (await this.o.api.formNames()).filter(n => n.toLowerCase() !== (this.name ?? '').toLowerCase());
    if (!names.length) return;
    const list = h('select', { size: '8', class: 'fd-pick', 'data-autofocus': '' }, ...names.map(n => h('option', { value: n }, n))) as HTMLSelectElement;
    list.selectedIndex = 0;
    const sub = this.noun === 'Report' ? 'subreport' : 'subform';
    const content = h('div', {}, h('div', {}, `What ${this.noun.toLowerCase()} do you want to use for the ${sub}?`), list);
    const r = await showDialog98(this.doc, { title: this.noun === 'Report' ? 'Subreport Wizard' : 'Subform Wizard', content, buttons: [{ label: 'OK', value: 'ok', default: true }, { label: 'Cancel', value: 'cancel', cancel: true }] });
    if (r === 'ok' && list.value) await this.setSubformSource(c, this.noun as 'Form', list.value);
  }

  /** An object dragged from the Database Window onto a section: a form (or table/query) becomes a subform. */
  private onObjectDrop(e: CustomEvent<{ category: string; name: string; clientX: number; clientY: number }>, kind: SectionKind): void {
    const { category, name, clientX, clientY } = e.detail;
    const type = category === this.noun.toLowerCase() ? this.noun as 'Form' : category === 'table' ? 'Table' : category === 'query' ? 'Query' : null;
    if (!type) return;
    const r = this.sectionEls.get(kind)!.getBoundingClientRect();
    const rect: Rect = { left: this.snapV(Math.round((clientX - r.left) * TWIPS_PER_PX)), top: this.snapV(Math.round((clientY - r.top) * TWIPS_PER_PX)), ...DEFAULT_SIZE.Subform };
    const c = this.createControl('Subform', kind, rect);
    this.fire(this.setSubformSource(c, type, name));
  }

  // -- context menus ---------------------------------------------------------------------------------------------------

  private hasProp(name: string): boolean {
    return this.f.propDefs(this.def, this.target()).some(d => d.name === name);
  }

  private async setProp(name: string, text: string): Promise<void> {
    const d = this.f.propDefs(this.def, this.target()).find(x => x.name === name);
    if (d) await this.writeProp(d, text);
  }

  private pickColor(name: string): void {
    const d = this.f.propDefs(this.def, this.target()).find(x => x.name === name);
    if (d) this.fire(this.buildProp(d));
  }

  /** The items of the right-click menu for the current selection. */
  contextItems(): PopupItem[] {
    const t = this.target();
    const has = this.sel.size > 0, many = this.sel.size > 1;
    const out: PopupItem[] = [];
    const props: PopupItem = { label: 'P&roperties', action: () => { this.sheet.show(true); this.sheet.refresh(true); } };
    const tabOrder: PopupItem = { label: 'Ta&b Order...', action: () => this.fire(this.tabOrder()) };
    const paste: PopupItem = { label: '&Paste', action: () => this.paste(), enabled: () => !!clipboard };
    if (t.kind !== 'controls') {
      out.push(paste);
      if (t.kind === 'section') out.push({ label: '&Fill/Back Color...', action: () => this.pickColor('BackColor') });
      out.push({ label: '&Build Event...', action: () => this.fire(this.build()) }, { separator: true }, ...(this.f.tabOrder ? [tabOrder] : []), props);
      return out;
    }
    const tab = this.selectedTab();
    const types = t.ids.map(id => byId(this.def, id)?.type).filter((x): x is FormControlType => !!x);
    out.push({ label: '&Build Event...', action: () => this.fire(this.build()), enabled: () => !many });
    out.push({ separator: true },
      { label: 'Cu&t', action: () => this.cut(), enabled: () => has }, { label: '&Copy', action: () => this.copy(), enabled: () => has }, paste);
    if (tab) {
      out.push({ separator: true },
        { label: '&Insert Page', action: () => this.insertPage() },
        { label: '&Delete Page', action: () => this.deletePageOfSelection() },
        { label: 'Page &Order...', action: () => this.fire(this.pageOrder()) });
    }
    const targets = types.length ? changeToTypes(types[0]).filter(x => types.every(ty => changeToTypes(ty).includes(x))) : [];
    out.push({ separator: true },
      { label: '&Align', submenu: [
        { label: '&Left', action: () => this.align('left'), enabled: () => many }, { label: '&Right', action: () => this.align('right'), enabled: () => many },
        { label: '&Top', action: () => this.align('top'), enabled: () => many }, { label: '&Bottom', action: () => this.align('bottom'), enabled: () => many },
        { label: 'To &Grid', action: () => this.align('grid') },
      ] },
      { label: '&Size', submenu: [
        { label: 'To &Fit', action: () => this.size('fit') }, { label: 'To &Grid', action: () => this.size('grid') },
        { label: 'To &Tallest', action: () => this.size('tallest'), enabled: () => many }, { label: 'To &Shortest', action: () => this.size('shortest'), enabled: () => many },
        { label: 'To &Widest', action: () => this.size('widest'), enabled: () => many }, { label: 'To &Narrowest', action: () => this.size('narrowest'), enabled: () => many },
      ] });
    if (targets.length) out.push({ label: 'Change &To', submenu: targets.map(ty => ({ label: TYPE_LABEL[ty], action: () => this.changeTo(ty) })) });
    if (this.hasProp('BackColor')) out.push({ label: '&Fill/Back Color...', action: () => this.pickColor('BackColor') });
    if (this.hasProp('ForeColor')) out.push({ label: 'Fo&nt/Fore Color...', action: () => this.pickColor('ForeColor') });
    if (this.hasProp('BorderColor')) out.push({ label: 'Line/Border Colo&r...', action: () => this.pickColor('BorderColor') });
    if (this.hasProp('SpecialEffect')) {
      out.push({ label: 'S&pecial Effect', submenu: ['Flat', 'Raised', 'Sunken', 'Etched', 'Shadowed', 'Chiseled'].map(l => ({ label: l, action: () => void this.setProp('SpecialEffect', l) })) });
    }
    out.push({ separator: true }, ...(this.f.tabOrder ? [tabOrder] : []), props);
    return out;
  }

  private onContextMenu(e: MouseEvent, kind: SectionKind): void {
    e.preventDefault();
    e.stopPropagation();
    const t = e.target as HTMLElement;
    const tabEl = t.closest<HTMLElement>('.fd-tab');
    const id = tabEl?.dataset.page ?? t.closest<HTMLElement>('.fd-ctl')?.dataset.id;
    if (id) { if (!this.sel.has(id)) this.select([id]); } else this.selectSection(kind);
    popupMenu(this.doc, e.clientX, e.clientY, this.contextItems());
  }

  codeChanged(code: string): void { this.def.code = code; if (code.trim()) this.def.props.HasModule = true; }

  renamed(name: string): void { this.name = name; this.syncTitle(); }

  // -- toolbar and menus -----------------------------------------------------------------------------------------------

  private button(icon: string, title: string, run: (e: MouseEvent) => void | Promise<void>): HTMLButtonElement {
    const b = h('button', { class: 'dbw-tool', title, 'aria-label': title, type: 'button' }) as HTMLButtonElement;
    b.innerHTML = icon;
    b.addEventListener('click', e => this.fire(Promise.resolve(run(e))));
    return b;
  }

  private toolbar(): HTMLElement {
    const sep = () => h('span', { class: 'dbw-sep' });
    return h('div', { class: 'dbw-toolbar fd-toolbar' },
      this.button(this.noun === 'Report' ? FD_ICONS.preview : FD_ICONS.formView, this.noun === 'Report' ? 'Print Preview' : 'Form View', () => this.formView()),
      this.button(ICONS.save, 'Save', async () => { await this.save(); }),
      sep(),
      this.button(FD_ICONS.cut, 'Cut', () => this.cut()),
      this.button(FD_ICONS.copy, 'Copy', () => this.copy()),
      this.button(FD_ICONS.paste, 'Paste', () => this.paste()),
      this.button(FD_ICONS.undo, 'Undo', () => this.undoLast()),
      sep(),
      this.button(FD_ICONS.fieldList, 'Field List', () => this.fieldList.toggle()),
      this.button(FD_ICONS.toolbox, 'Toolbox', () => this.toolbox.toggle()),
      this.button(FD_ICONS.code, 'Code', () => this.viewCode()),
      this.button(FD_ICONS.properties, 'Properties', () => this.toggleProperties()),
      this.button(FD_ICONS.build, 'Build', () => this.build()),
      sep(),
      this.button(FD_ICONS.bold, 'Bold', () => this.fontToggle('FontBold')),
      this.button(FD_ICONS.italic, 'Italic', () => this.fontToggle('FontItalic')),
      this.button(FD_ICONS.underline, 'Underline', () => this.fontToggle('FontUnderline')),
      this.button(FD_ICONS.alignLeft, 'Align Left', () => this.textAlign('left')),
      this.button(FD_ICONS.alignCenter, 'Center', () => this.textAlign('center')),
      this.button(FD_ICONS.alignRight, 'Align Right', () => this.textAlign('right')));
  }

  /** Bold / Italic / Underline for the selected controls that have a font. */
  private fontToggle(name: 'FontBold' | 'FontItalic' | 'FontUnderline'): void {
    const cs = [...this.sel].map(id => byId(this.def, id)).filter((c): c is FormControl => !!c && FONT_TYPES.has(c.type));
    if (!cs.length) return;
    const key = ({ FontBold: 'bold', FontItalic: 'italic', FontUnderline: 'underline' } as const)[name];
    const font = (c: FormControl): FontValue => ({ ...DEFAULT_FONT, ...(prop<FontValue>(c, 'Font') ?? {}) });
    const on = !cs.every(c => font(c)[key]);
    this.change(() => { for (const c of cs) c.props['Font'] = { ...font(c), [key]: on }; });
  }

  private textAlign(a: 'left' | 'center' | 'right'): void {
    const cs = [...this.sel].map(id => byId(this.def, id)).filter((c): c is FormControl => !!c && ['Label', 'TextBox', 'ComboBox'].includes(c.type));
    if (cs.length) this.change(() => { for (const c of cs) c.props['TextAlign'] = a; });
  }

  /** Build (...): for an event property that is selected in the sheet nothing else knows; opens the code. */
  private async build(): Promise<void> {
    const t = this.target();
    if (t.kind === 'controls' && t.ids.length !== 1) { await this.viewCode(); return; }
    const ev = this.f.defaultEvent(t, t.kind === 'controls' ? byId(this.def, t.ids[0])?.type : undefined);
    if (ev) { await this.buildEvent({ name: ev, label: spaced(ev), tab: 'event', kind: 'event' }); return; }
    await this.viewCode();
  }

  private menuStrip(): HTMLElement {
    const has = () => this.sel.size > 0;
    const many = () => this.sel.size > 1;
    const menus: [string, () => PopupItem[]][] = [
      ['&Edit', () => [
        { label: '&Undo', shortcut: 'Ctrl+Z', action: () => this.undoLast(), enabled: () => this.undo.canUndo },
        { separator: true },
        { label: 'Cu&t', shortcut: 'Ctrl+X', action: () => this.cut(), enabled: has },
        { label: '&Copy', shortcut: 'Ctrl+C', action: () => this.copy(), enabled: has },
        { label: '&Paste', shortcut: 'Ctrl+V', action: () => this.paste(), enabled: () => !!clipboard },
        { label: 'D&uplicate', shortcut: 'Ctrl+D', action: () => this.duplicate(), enabled: has },
        { label: '&Delete', shortcut: 'Del', action: () => this.deleteSelection(), enabled: has },
        { separator: true },
        { label: 'Select &All', shortcut: 'Ctrl+A', action: () => this.selectAll() },
        { label: `Select &${this.noun}`, action: () => this.selectForm() },
      ]],
      ['&View', () => [
        { label: '&Design View', checked: () => true, action: () => {} },
        this.noun === 'Report' ? { label: 'Print Pre&view', action: () => this.fire(this.formView()) } : { label: '&Form View', action: () => this.fire(this.formView()) },
        { separator: true },
        ...(this.f.tabOrder ? [{ label: 'Ta&b Order...', action: () => this.fire(this.tabOrder()) }] : []),
        ...(this.o.viewItems ? this.o.viewItems(this) : []),
        { separator: true },
        { label: '&Code', shortcut: 'F7', action: () => this.fire(this.viewCode()) },
        { label: 'Field &List', checked: () => this.fieldList.wanted, action: () => this.fieldList.toggle() },
        { label: '&Properties', shortcut: 'F4', checked: () => this.sheet.wanted, action: () => this.toggleProperties() },
        { label: 'Toolbo&x', checked: () => this.toolbox.wanted, action: () => this.toolbox.toggle() },
        { separator: true },
        { label: '&Ruler', checked: () => this.showRuler, action: () => { this.showRuler = !this.showRuler; this.render(); } },
        { label: '&Grid', checked: () => this.showGrid, action: () => { this.showGrid = !this.showGrid; this.render(); } },
        { separator: true },
        ...this.f.sectionPairs.map(p => ({ label: p.label, checked: () => !!section(this.def, p.ids[0])?.enabled, action: () => this.fire(this.toggleSections(p.ids)) })),
      ]],
      ['F&ormat', () => [
        { label: '&Align', submenu: [
          { label: '&Left', action: () => this.align('left'), enabled: many },
          { label: '&Right', action: () => this.align('right'), enabled: many },
          { label: '&Top', action: () => this.align('top'), enabled: many },
          { label: '&Bottom', action: () => this.align('bottom'), enabled: many },
          { label: 'To &Grid', action: () => this.align('grid'), enabled: has },
        ] },
        { label: '&Size', submenu: [
          { label: 'To &Fit', action: () => this.size('fit'), enabled: has },
          { label: 'To &Grid', action: () => this.size('grid'), enabled: has },
          { label: 'To &Tallest', action: () => this.size('tallest'), enabled: many },
          { label: 'To &Shortest', action: () => this.size('shortest'), enabled: many },
          { label: 'To &Widest', action: () => this.size('widest'), enabled: many },
          { label: 'To &Narrowest', action: () => this.size('narrowest'), enabled: many },
        ] },
        { separator: true },
        { label: 'Snap to Gri&d', checked: () => this.snapOn, action: () => { this.snapOn = !this.snapOn; } },
        { separator: true },
        { label: 'Bring to &Front', action: () => this.zorder('front'), enabled: has },
        { label: 'Send to Bac&k', action: () => this.zorder('back'), enabled: has },
      ]],
    ];
    const strip = h('div', { class: 'fd-menus' });
    for (const [label, items] of menus) {
      const amp = label.indexOf('&');
      const el = h('span', { class: 'fd-menu', role: 'button', tabindex: '-1' },
        label.slice(0, amp), h('u', {}, label[amp + 1]), label.slice(amp + 2));
      el.addEventListener('mousedown', e => {
        e.preventDefault();
        const r = el.getBoundingClientRect();
        popupMenu(this.doc, r.left, r.bottom, items());
      });
      strip.append(el);
    }
    return strip;
  }

  // -- form view, save, close ------------------------------------------------------------------------------------------

  private async formView(): Promise<void> {
    if (!this.o.formView || !this.o.formView('')) {
      await messageBox98(this.doc, { prompt: `${this.noun === 'Report' ? 'Print Preview' : 'Form view'} is not available yet.`, title: APP, buttons: 64 });
      return;
    }
    if ((this.dirty || !this.name) && !(await this.save())) return;
    this.o.formView(this.name!);
  }

  async save(): Promise<boolean> {
    try {
      const name = this.name ?? (await this.askName());
      if (!name) return false;
      const live = this.o.code?.live(name);
      if (live !== null && live !== undefined) this.def.code = live;
      await this.o.api.save(name, this.f.serialize(this.def));
      this.o.code?.saved(name, this.def.code);
      this.name = name;
      this.dirtyFlag = false;
      this.syncTitle();
      this.o.onSaved(name);
      return true;
    } catch (e) {
      this.o.onError(e);
      return false;
    }
  }

  /** Asks for the name of a new form until one is free (or cancelled: ''). */
  private async askName(): Promise<string> {
    const taken = await this.o.api.formNames();
    let proposal = this.o.defaultName ?? nextName(this.noun, taken);
    for (;;) {
      const name = (await inputBox98(this.doc, { prompt: `${this.noun} Name:`, title: 'Save As', defaultText: proposal })).trim();
      if (!name) return '';
      if (!validObjectName(name)) {
        await messageBox98(this.doc, { prompt: `'${name}' isn't a valid name. Names can't contain . ! \` [ ] or start with a space.`, title: APP, buttons: 48 });
      } else if ((await this.o.api.formNames()).some(n => n.toLowerCase() === name.toLowerCase())) {
        await messageBox98(this.doc, { prompt: `A ${this.noun.toLowerCase()} named '${name}' already exists. Enter another name.`, title: APP, buttons: 48 });
      } else {
        return name;
      }
      proposal = name;
    }
  }

  private onClose(): boolean {
    if (this.closing || !this.dirty) { this.dispose(); return true; }
    this.fire(this.askSaveThenClose());
    return false;
  }

  dispose(): void {
    this.observer?.disconnect();
    for (const p of [this.toolbox, this.fieldList, this.sheet]) p.dispose();
  }

  async confirmClose(): Promise<boolean> {
    if (!this.dirty) return true;
    const a = await messageBox98(this.doc, {
      prompt: `Do you want to save changes to the design of ${this.noun.toLowerCase()} '${this.name ?? this.o.defaultName ?? `${this.noun}1`}'?`, title: APP, buttons: 3 + 48,
    });
    if (a === vbYes) return this.save();
    return a === vbNo;
  }

  private async askSaveThenClose(): Promise<void> {
    if (!(await this.confirmClose())) return;
    this.closing = true;
    this.win.close();
  }
}

const intersects = (r: Rect, c: Rect) =>
  c.left <= r.left + r.width && c.left + c.width >= r.left && c.top <= r.top + r.height && c.top + c.height >= r.top;

const inside = (r: Rect, g: Rect) => {
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  return cx > g.left && cx < g.left + g.width && cy > g.top && cy < g.top + g.height;
};
