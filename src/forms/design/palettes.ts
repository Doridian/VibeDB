// The floating tool windows of Form Design: the Toolbox, the Field List and the property sheet. They float above the
// MDI windows (inside the MDI area) and are shown only while their designer is the active window.

import { createCombo, type Combo } from '@vb/ui98/combo';
import { createTitleBar, h } from '@vb/ui98/dom';
import { EVENT_PROCEDURE, type FormDef } from '../formModel';
import type { DesignField } from './designOps';
import { TOOLS, type Tool } from './formIcons';
import { cssColor } from './controlView';
import { TABS, builderOf, onTab, parseColor, propDefs, readProp, type PropDef, type PropTab, type Target } from './propertyDefs';

const PALETTE_Z = 60000;

/** A small tool window with a title bar (close box hides it), dragged by its title. */
export class Palette {
  readonly el: HTMLElement;
  readonly body: HTMLElement;
  private readonly titleText: HTMLElement;
  /** The user wants it (View menu); it is still hidden while the designer is inactive. */
  wanted = false;
  private active = false;
  onHide?: () => void;

  constructor(private readonly host: HTMLElement, title: string, cls: string, x: number, y: number) {
    const t = createTitleBar(title, { onClose: () => { this.wanted = false; this.sync(); this.onHide?.(); } });
    this.titleText = t.text;
    t.bar.classList.add('fd-palette-title');
    this.body = h('div', { class: `fd-palette-body ${cls}-body` });
    this.el = h('div', { class: `window fd-palette ${cls}`, style: { left: `${x}px`, top: `${y}px`, zIndex: String(PALETTE_Z), display: 'none' } }, t.bar, this.body);
    t.bar.addEventListener('mousedown', e => this.drag(e));
    host.append(this.el);
  }

  setTitle(t: string): void { this.titleText.textContent = t; }
  show(on = true): void { this.wanted = on; this.sync(); }
  toggle(): void { this.show(!this.wanted); }
  setActive(on: boolean): void { this.active = on; this.sync(); }
  get visible(): boolean { return this.wanted && this.active; }
  private sync(): void { this.el.style.display = this.visible ? '' : 'none'; }
  dispose(): void { this.el.remove(); }

  private drag(e: MouseEvent): void {
    if (e.button !== 0 || (e.target as Element).closest('.title-bar-controls')) return;
    e.preventDefault();
    const doc = this.el.ownerDocument;
    const sx = e.clientX, sy = e.clientY, x0 = parseInt(this.el.style.left) || 0, y0 = parseInt(this.el.style.top) || 0;
    const move = (ev: MouseEvent) => {
      const maxX = this.host.clientWidth ? this.host.clientWidth - 40 : Infinity;
      const maxY = this.host.clientHeight ? this.host.clientHeight - 20 : Infinity;
      this.el.style.left = `${Math.min(maxX, Math.max(-20, x0 + ev.clientX - sx))}px`;
      this.el.style.top = `${Math.min(maxY, Math.max(0, y0 + ev.clientY - sy))}px`;
    };
    const up = () => { doc.removeEventListener('mousemove', move, true); doc.removeEventListener('mouseup', up, true); };
    doc.addEventListener('mousemove', move, true);
    doc.addEventListener('mouseup', up, true);
  }
}

// -- Toolbox -----------------------------------------------------------------------------------------------------------

export class Toolbox extends Palette {
  private tool: Tool = 'pointer';
  /** Double-clicking a tool keeps it after drawing (until another tool is picked). */
  locked = false;
  private readonly buttons = new Map<Tool, HTMLButtonElement>();

  /** `titles`: other tooltips for some tools (Report Design: Subreport). */
  constructor(host: HTMLElement, x: number, y: number, titles?: Partial<Record<Tool, string>>) {
    super(host, 'Toolbox', 'fd-toolbox', x, y);
    for (const t of TOOLS) {
      const title = titles?.[t.tool] ?? t.title;
      const b = h('button', { type: 'button', class: 'fd-tool', title, 'aria-label': title, dataset: { tool: t.tool } }) as HTMLButtonElement;
      b.innerHTML = t.icon;
      b.addEventListener('click', () => this.pick(t.tool, false));
      b.addEventListener('dblclick', () => this.pick(t.tool, true));
      this.buttons.set(t.tool, b);
      this.body.append(b);
    }
    this.syncButtons();
  }

  get current(): Tool { return this.tool; }

  pick(tool: Tool, lock = false): void {
    this.tool = tool;
    this.locked = lock && tool !== 'pointer';
    this.syncButtons();
  }

  /** After a control is drawn: back to the pointer unless the tool is locked. */
  drawn(): void { if (!this.locked) this.pick('pointer'); }

  private syncButtons(): void {
    for (const [t, b] of this.buttons) {
      b.classList.toggle('fd-tool-on', t === this.tool);
      b.setAttribute('aria-pressed', String(t === this.tool));
    }
  }
}

// -- Field List --------------------------------------------------------------------------------------------------------

export interface FieldListHooks {
  /** Fields dropped at a point of the page (client coordinates). */
  drop(fields: DesignField[], clientX: number, clientY: number): void;
}

export class FieldList extends Palette {
  private fields: DesignField[] = [];
  private selected = new Set<string>();
  private anchor = -1;
  private readonly list: HTMLElement;

  constructor(host: HTMLElement, x: number, y: number, private readonly hooks: FieldListHooks) {
    super(host, 'Field List', 'fd-fieldlist', x, y);
    this.list = h('div', { class: 'fd-fields', role: 'listbox' });
    this.body.append(this.list);
  }

  setFields(source: string, fields: DesignField[]): void {
    this.setTitle(source || 'Field List');
    this.fields = fields;
    this.selected.clear();
    this.render();
  }

  private render(): void {
    this.list.replaceChildren(...this.fields.map((f, i) => {
      const row = h('div', { class: `fd-field${this.selected.has(f.name) ? ' selected' : ''}`, role: 'option', dataset: { field: f.name } }, f.name);
      row.addEventListener('mousedown', e => this.press(e, i));
      return row;
    }));
    if (!this.fields.length) this.list.append(h('div', { class: 'fd-fields-empty' }, '(no record source)'));
  }

  private press(e: MouseEvent, i: number): void {
    if (e.button !== 0) return;
    e.preventDefault();
    const name = this.fields[i].name;
    if (e.shiftKey && this.anchor >= 0) {
      const [a, b] = [Math.min(this.anchor, i), Math.max(this.anchor, i)];
      this.selected = new Set(this.fields.slice(a, b + 1).map(f => f.name));
    } else if (e.ctrlKey || e.metaKey) {
      if (this.selected.has(name)) this.selected.delete(name); else this.selected.add(name);
      this.anchor = i;
    } else {
      if (!this.selected.has(name)) this.selected = new Set([name]);
      this.anchor = i;
    }
    this.render();
    if (!this.selected.has(name)) return;
    const dragged = this.fields.filter(f => this.selected.has(f.name));
    this.dragFields(e, dragged);
  }

  /** Drags the fields with a little ghost; dropping on a section creates the controls. */
  private dragFields(e: MouseEvent, fields: DesignField[]): void {
    const doc = this.el.ownerDocument;
    const sx = e.clientX, sy = e.clientY;
    let ghost: HTMLElement | null = null;
    const move = (ev: MouseEvent) => {
      if (!ghost && Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) < 4) return;
      if (!ghost) {
        ghost = h('div', { class: 'fd-drag-ghost' }, fields.length > 1 ? `${fields.length} fields` : fields[0].name);
        doc.body.append(ghost);
      }
      ghost.style.left = `${ev.clientX + 8}px`;
      ghost.style.top = `${ev.clientY + 8}px`;
    };
    const up = (ev: MouseEvent) => {
      doc.removeEventListener('mousemove', move, true);
      doc.removeEventListener('mouseup', up, true);
      if (!ghost) return;
      ghost.remove();
      this.hooks.drop(fields, ev.clientX, ev.clientY);
    };
    doc.addEventListener('mousemove', move, true);
    doc.addEventListener('mouseup', up, true);
  }
}

// -- property sheet ----------------------------------------------------------------------------------------------------

export interface SheetHooks {
  form(): FormDef;
  target(): Target;
  /** The object combo's entries and the one shown. */
  objects(): { label: string; key: string }[];
  currentObject(): string;
  selectObject(key: string): void;
  /** The heading: "Form", "Text Box: Text0" ... */
  caption(): string;
  sources(): Promise<string[]>;
  fieldNames(): string[];
  /** A property was edited: returns an error message to show, or null. */
  write(d: PropDef, text: string): Promise<string | null>;
  /** The ... button of an event property. */
  build(d: PropDef): void;
  /** The ... button of an expression, record source or colour property: the builder or dialog (writes the value itself). */
  buildProp(d: PropDef): void;
  refuse(message: string): Promise<void>;
  /** The property definitions and reading for the design (default: the form's). */
  defs?(def: FormDef, t: Target): PropDef[];
  read?(def: FormDef, t: Target, d: PropDef): string;
}

interface Row { def: PropDef; set(text: string): void; input: HTMLInputElement }

export class PropertySheet extends Palette {
  private tab: PropTab | 'all' = 'all';
  private readonly objCombo: Combo;
  private readonly tabStrip: HTMLElement;
  private readonly rowsEl: HTMLElement;
  private rows: Row[] = [];
  private signature = '';
  private sourceNames: string[] = [];

  constructor(host: HTMLElement, x: number, y: number, private readonly hooks: SheetHooks) {
    super(host, 'Form', 'fd-sheet', x, y);
    this.objCombo = createCombo({ items: [], onChange: v => { const o = hooks.objects().find(x => x.label === v); if (o) hooks.selectObject(o.key); } });
    this.objCombo.el.classList.add('fd-sheet-object');
    this.tabStrip = h('div', { class: 'fd-sheet-tabs', role: 'tablist' });
    for (const t of TABS) {
      const el = h('div', { class: 'fd-sheet-tab', role: 'tab', tabindex: '0', dataset: { tab: t.id } }, t.label);
      el.addEventListener('click', () => { this.tab = t.id; this.refresh(true); });
      this.tabStrip.append(el);
    }
    this.rowsEl = h('div', { class: 'fd-sheet-rows' });
    this.body.append(this.objCombo.el, this.tabStrip, h('div', { class: 'fd-sheet-panel' }, this.rowsEl));
  }

  get currentTab(): PropTab | 'all' { return this.tab; }
  selectTab(t: PropTab | 'all'): void { this.tab = t; this.refresh(true); }

  /** Re-reads the target; rows are rebuilt only when the set of properties changed. */
  refresh(force = false): void {
    if (!this.visible && !force) { this.signature = ''; return; }
    this.setTitle(this.hooks.caption());
    const objs = this.hooks.objects();
    this.objCombo.setItems(objs.map(o => o.label));
    this.objCombo.setValue(objs.find(o => o.key === this.hooks.currentObject())?.label ?? '');
    for (const el of this.tabStrip.children) (el as HTMLElement).classList.toggle('selected', (el as HTMLElement).dataset.tab === this.tab);
    const def = this.hooks.form(), target = this.hooks.target();
    const defs = onTab((this.hooks.defs ?? propDefs)(def, target), this.tab);
    const sig = `${JSON.stringify(target)}|${this.tab}|${defs.map(d => d.name).join(',')}`;
    if (force || sig !== this.signature) this.build(defs);
    this.signature = sig;
    const focused = this.el.ownerDocument.activeElement;
    for (const r of this.rows) if (r.input !== focused) r.set((this.hooks.read ?? readProp)(def, target, r.def));
  }

  private build(defs: PropDef[]): void {
    void this.hooks.sources().then(s => { this.sourceNames = s; });
    this.rows = defs.map(d => this.row(d));
    this.rowsEl.replaceChildren(...this.rows.map(r => r.input.closest('.fd-prop')!));
  }

  private row(d: PropDef): Row {
    const commit = async (text: string) => {
      const problem = await this.hooks.write(d, text);
      if (problem) {
        set((this.hooks.read ?? readProp)(this.hooks.form(), this.hooks.target(), d));
        await this.hooks.refuse(problem);
      }
    };
    let control: HTMLElement;
    let input: HTMLInputElement;
    let set: (t: string) => void;
    const listOf = (): string[] | null => {
      switch (d.kind) {
        case 'bool': return ['Yes', 'No'];
        case 'enum': return d.items!.map(([, l]) => l);
        case 'event': return [EVENT_PROCEDURE];
        case 'recordSource': return this.sourceNames;
        case 'controlSource': return this.hooks.fieldNames();
        default: return null;
      }
    };
    const items = listOf();
    if (items) {
      const editable = !(d.kind === 'bool' || d.kind === 'enum');
      const combo = createCombo({ items, editable, onChange: v => void commit(v) });
      // lists that change (sources, fields) are re-read when the list opens
      combo.el.querySelector('.cb98-arrow')?.addEventListener('mousedown', () => { const now = listOf(); if (now) combo.setItems(now); }, true);
      combo.el.classList.add('fd-prop-combo');
      input = combo.el.querySelector('input')!;
      if (editable) input.addEventListener('change', () => void commit(input.value));
      control = combo.el;
      set = t => combo.setValue(t);
    } else {
      input = h('input', { type: 'text', class: 'fd-prop-input' }) as HTMLInputElement;
      input.addEventListener('change', () => void commit(input.value));
      control = input;
      set = t => { input.value = t; };
    }
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); input.dispatchEvent(new Event('change')); } });
    const cells: HTMLElement[] = [h('label', { class: 'fd-prop-label', title: d.label }, d.label), h('div', { class: 'fd-prop-value' }, control)];
    if (d.kind === 'event') {
      const b = h('button', { type: 'button', class: 'fd-prop-build', title: 'Build', 'aria-label': `Build ${d.label}` }, '...');
      b.addEventListener('click', () => this.hooks.build(d));
      cells[1].append(b);
    } else if (builderOf(d)) {
      const b = h('button', { type: 'button', class: 'fd-prop-build', title: 'Build', 'aria-label': `Build ${d.label}` }, '...');
      b.addEventListener('click', () => this.hooks.buildProp(d));
      cells[1].append(b);
    }
    if (d.kind === 'color') {
      // a swatch of the colour before the number, as the classic tool shows
      const sw = h('span', { class: 'fd-prop-swatch' });
      cells[1].classList.add('fd-prop-color');
      cells[1].prepend(sw);
      const base = set;
      set = t => { base(t); const n = parseColor(t); sw.style.background = n === null ? 'transparent' : cssColor(n, '#c0c0c0'); };
    }
    h('div', { class: 'fd-prop', dataset: { prop: d.name } }, ...cells);
    return { def: d, set, input };
  }
}
