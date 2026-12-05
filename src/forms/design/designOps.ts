// The DOM-free operations of Form Design: creating controls (with attached labels), the Format menu (align, size,
// z-order), delete / copy / paste, nudging, undo, and the layouts AutoForm and the Form Wizard generate. Everything
// works on a FormDef in place, in twips.

import type { DataType, LookupProps } from '../../schema/types';
import {
  DEFAULT_SIZE, newForm, nextControlName, section, type FormControl, type FormControlType, type FormDef, type FormPropValue,
  type SectionKind,
} from '../formModel';

/** The snap grid (twips): 24 per inch, the classic default. */
export const GRID = 60;
/** Grid dots are drawn every this many twips. */
export const GRID_DOTS = 120;
export const TWIPS_PER_PX = 15;
/** The gap between an attached label and its control. */
const LABEL_GAP = 60;

export interface Rect { left: number; top: number; width: number; height: number }

/** A field of the record source, as the Field List and the wizards see it. */
export interface DesignField {
  name: string;
  type?: DataType;
  caption?: string;
  /** Text: the Field Size. */
  size?: number;
  format?: string;
  lookup?: LookupProps;
}

export const snap = (v: number, grid = GRID): number => Math.round(v / grid) * grid;

let idCounter = 0;
/** A control id unique within the form. */
export function newId(def: FormDef): string {
  const used = new Set(def.controls.map(c => c.id));
  for (;;) {
    const id = `c${Date.now().toString(36)}${(idCounter++).toString(36)}`;
    if (!used.has(id)) return id;
  }
}

export const byId = (def: FormDef, id: string): FormControl | undefined => def.controls.find(c => c.id === id);

/** The label attached to `id`, if any. */
export const labelOf = (def: FormDef, id: string): FormControl | undefined => def.controls.find(c => c.attachedTo === id);

/** Types that get an attached label when drawn (the classic tool's "Auto Label"). */
export const LABELLED: ReadonlySet<FormControlType> = new Set<FormControlType>(['TextBox', 'ComboBox', 'ListBox', 'CheckBox', 'OptionButton', 'ToggleButton', 'OptionGroup', 'Subform']);
/** Of those, the ones whose label goes to the right of the control. */
const LABEL_RIGHT: ReadonlySet<FormControlType> = new Set<FormControlType>(['CheckBox', 'OptionButton']);

/** A rough text width for MS Sans Serif 8 pt (twips), for sizing labels to their caption. */
export function textWidth(text: string): number {
  return Math.max(120, Math.round(text.length * 90 + 60));
}

function nameFree(def: FormDef, name: string): boolean {
  const l = name.toLowerCase();
  return !def.controls.some(c => c.name.toLowerCase() === l);
}

/** A control name from a field name ("Unit Price" stays as it is), or the type's next free name. */
function controlName(def: FormDef, type: FormControlType, field?: string): string {
  if (field && nameFree(def, field)) return field;
  return nextControlName(def, type);
}

export interface NewControlOptions {
  /** Bind to this field (ControlSource) and name the control after it. */
  field?: string;
  /** The attached label's caption (default: "<Name>:" ). */
  labelCaption?: string;
  /** No attached label even for a type that usually gets one. */
  noLabel?: boolean;
  /** Where the attached label goes; default by type (left; right for check boxes and option buttons). */
  labelSide?: 'left' | 'right' | 'above';
  props?: Record<string, FormPropValue>;
}

/**
 * Adds a control drawn at `r` in `kind`, plus its attached label for the labelled types (left of it, as wide as its
 * caption; moved right when there is no room). Returns the new controls (the control first).
 */
export function addControl(def: FormDef, type: FormControlType, kind: SectionKind, r: Rect, o: NewControlOptions = {}): FormControl[] {
  const c: FormControl = {
    id: newId(def), name: controlName(def, type, o.field), type, section: kind, parentId: null,
    left: Math.max(0, r.left), top: Math.max(0, r.top), width: Math.max(0, r.width), height: Math.max(0, r.height),
    props: { ...(o.props ?? {}) },
  };
  if (o.field) c.props['ControlSource'] = o.field;
  if (type === 'Label' && !('Caption' in c.props)) c.props['Caption'] = c.name;
  if (type === 'CommandButton' || type === 'ToggleButton') c.props['Caption'] ??= c.name;
  def.controls.push(c);
  const out = [c];
  if (LABELLED.has(type) && !o.noLabel) {
    const caption = o.labelCaption ?? `${c.name}:`;
    const lw = textWidth(caption);
    const side = o.labelSide ?? (LABEL_RIGHT.has(type) ? 'right' : 'left');
    const lh = DEFAULT_SIZE.Label.height;
    let left: number, top: number;
    if (side === 'right') { left = c.left + c.width + LABEL_GAP; top = c.top; }
    else if (side === 'above' || type === 'OptionGroup') { left = c.left + (type === 'OptionGroup' ? 120 : 0); top = Math.max(0, c.top - (type === 'OptionGroup' ? lh / 2 : lh)); }
    else {
      left = c.left - LABEL_GAP - lw;
      top = c.top;
      if (left < 0) { c.left += -left; left = 0; }
    }
    const label: FormControl = {
      id: newId(def), name: nextControlName(def, 'Label'), type: 'Label', section: kind, parentId: null,
      left, top, width: lw, height: lh, props: { Caption: caption }, attachedTo: c.id,
    };
    if (type === 'OptionGroup') label.props['BackStyle'] = 'normal';
    def.controls.push(label);
    out.push(label);
  }
  return out;
}

/** What a field becomes when dropped from the Field List or placed by a wizard: type, size and props. */
export function controlForField(f: DesignField): { type: FormControlType; width: number; height: number; props: Record<string, FormPropValue> } {
  const lk = f.lookup;
  const props: Record<string, FormPropValue> = {};
  if (f.type === 'yesno' && (!lk || lk.displayControl === 'checkbox')) return { type: 'CheckBox', ...DEFAULT_SIZE.CheckBox, props };
  if (lk && (lk.displayControl === 'combobox' || lk.displayControl === 'listbox')) {
    props['RowSourceType'] = lk.rowSourceType === 'values' ? 'Value List' : 'Table/Query';
    if (lk.rowSource) props['RowSource'] = lk.rowSource;
    if (lk.columnCount) props['ColumnCount'] = lk.columnCount;
    if (lk.boundColumn) props['BoundColumn'] = lk.boundColumn;
    if (lk.columnWidths) props['ColumnWidths'] = lk.columnWidths;
    if (lk.columnHeads) props['ColumnHeads'] = true;
    if (lk.displayControl === 'combobox') {
      if (lk.listRows) props['ListRows'] = lk.listRows;
      if (lk.listWidth) props['ListWidth'] = lk.listWidth;
      if (lk.limitToList) props['LimitToList'] = true;
      return { type: 'ComboBox', width: 1800, height: DEFAULT_SIZE.ComboBox.height, props };
    }
    return { type: 'ListBox', width: 1800, height: DEFAULT_SIZE.ListBox.height, props };
  }
  if (f.format) props['Format'] = f.format;
  switch (f.type) {
    case 'memo': return { type: 'TextBox', width: 3600, height: 720, props };
    case 'text': case 'hyperlink': {
      const size = f.size ?? 50;
      return { type: 'TextBox', width: Math.min(3600, Math.max(720, snap(size * 60 + 240, 60))), height: DEFAULT_SIZE.TextBox.height, props };
    }
    case 'datetime': case 'currency': case 'number': case 'autonumber':
      return { type: 'TextBox', width: 1200, height: DEFAULT_SIZE.TextBox.height, props };
    default: return { type: 'TextBox', ...DEFAULT_SIZE.TextBox, props };
  }
}

const fieldCaption = (f: DesignField) => `${f.caption || f.name}:`;

/** Adds bound controls for `fields` (Field List drop): one under the other from (left, top), labels to the left. */
export function addFieldControls(def: FormDef, kind: SectionKind, fields: DesignField[], left: number, top: number): FormControl[] {
  const out: FormControl[] = [];
  let y = top;
  for (const f of fields) {
    const spec = controlForField(f);
    const made = addControl(def, spec.type, kind, { left, top: y, width: spec.width, height: spec.height }, {
      field: f.name, labelCaption: fieldCaption(f), props: spec.props,
    });
    out.push(...made);
    y += Math.max(spec.height, DEFAULT_SIZE.Label.height) + GRID * 2;
  }
  growToFit(def, kind);
  return out;
}

/** Makes the section tall enough and the form wide enough for its controls. */
export function growToFit(def: FormDef, kind: SectionKind): void {
  const s = section(def, kind);
  for (const c of def.controls) {
    if (c.section !== kind) continue;
    s.height = Math.max(s.height, c.top + c.height);
    def.props.Width = Math.max(def.props.Width, c.left + c.width);
  }
}

// -- selection groups ------------------------------------------------------------------------------------------------

/** The ids that move together with `ids`: attached labels and their controls, and the children of option groups. */
export function moveSet(def: FormDef, ids: Iterable<string>): string[] {
  const out = new Set<string>();
  const add = (id: string) => {
    if (out.has(id)) return;
    const c = byId(def, id);
    if (!c) return;
    out.add(id);
    if (c.attachedTo) add(c.attachedTo);
    const l = labelOf(def, id);
    if (l) add(l.id);
    for (const k of def.controls) if (k.parentId === id) add(k.id);
  };
  for (const id of ids) add(id);
  return [...out];
}

/** Moves controls by (dx, dy) twips, keeping them inside the section's left/top edge; `kind` moves them to another section. */
export function moveControls(def: FormDef, ids: string[], dx: number, dy: number, kind?: SectionKind): void {
  const cs = ids.map(id => byId(def, id)).filter((c): c is FormControl => !!c);
  if (!cs.length) return;
  // the whole group stops at the edge, so it keeps its shape
  const minL = Math.min(...cs.map(c => c.left)), minT = Math.min(...cs.map(c => c.top));
  dx = Math.max(dx, -minL);
  dy = Math.max(dy, -minT);
  for (const c of cs) {
    c.left += dx;
    c.top += dy;
    if (kind) c.section = kind;
  }
}

export type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

/** The rectangle after dragging handle `h` by (dx, dy); never negative in size. */
export function resizeRect(r: Rect, h: Handle, dx: number, dy: number, grid = 0): Rect {
  let { left, top, width, height } = r;
  let right = left + width, bottom = top + height;
  const s = (v: number) => (grid ? snap(v, grid) : v);
  if (h.includes('w')) left = Math.min(s(left + dx), right);
  if (h.includes('e')) right = Math.max(s(right + dx), left);
  if (h.includes('n')) top = Math.min(s(top + dy), bottom);
  if (h.includes('s')) bottom = Math.max(s(bottom + dy), top);
  left = Math.max(0, left);
  top = Math.max(0, top);
  width = right - left;
  height = bottom - top;
  return { left, top, width, height };
}

// -- Format menu -----------------------------------------------------------------------------------------------------

export type AlignHow = 'left' | 'right' | 'top' | 'bottom' | 'grid';

/** Format > Align: the selected controls line up with the outermost one (each moves alone, labels stay put). */
export function alignControls(def: FormDef, ids: string[], how: AlignHow): void {
  const cs = ids.map(id => byId(def, id)).filter((c): c is FormControl => !!c);
  if (!cs.length) return;
  if (how === 'grid') { for (const c of cs) { c.left = snap(c.left); c.top = snap(c.top); } return; }
  if (cs.length < 2) return;
  const v = how === 'left' ? Math.min(...cs.map(c => c.left))
    : how === 'right' ? Math.max(...cs.map(c => c.left + c.width))
    : how === 'top' ? Math.min(...cs.map(c => c.top))
    : Math.max(...cs.map(c => c.top + c.height));
  for (const c of cs) {
    if (how === 'left') c.left = v;
    else if (how === 'right') c.left = v - c.width;
    else if (how === 'top') c.top = v;
    else c.top = v - c.height;
  }
}

export type SizeHow = 'tallest' | 'shortest' | 'widest' | 'narrowest' | 'grid' | 'fit';

/** Format > Size. 'fit' sizes labels and buttons to their caption. */
export function sizeControls(def: FormDef, ids: string[], how: SizeHow): void {
  const cs = ids.map(id => byId(def, id)).filter((c): c is FormControl => !!c);
  if (!cs.length) return;
  switch (how) {
    case 'tallest': { const v = Math.max(...cs.map(c => c.height)); for (const c of cs) c.height = v; break; }
    case 'shortest': { const v = Math.min(...cs.map(c => c.height)); for (const c of cs) c.height = v; break; }
    case 'widest': { const v = Math.max(...cs.map(c => c.width)); for (const c of cs) c.width = v; break; }
    case 'narrowest': { const v = Math.min(...cs.map(c => c.width)); for (const c of cs) c.width = v; break; }
    case 'grid':
      for (const c of cs) {
        c.width = Math.max(GRID, snap(c.left + c.width) - c.left);
        c.height = Math.max(GRID, snap(c.top + c.height) - c.top);
      }
      break;
    case 'fit':
      for (const c of cs) {
        const cap = c.props['Caption'];
        if (typeof cap === 'string' && (c.type === 'Label' || c.type === 'CommandButton' || c.type === 'ToggleButton')) {
          c.width = textWidth(cap) + (c.type === 'Label' ? 0 : 240);
          c.height = c.type === 'Label' ? DEFAULT_SIZE.Label.height : Math.max(c.height, 360);
        }
      }
      break;
  }
}

/** Format > Bring to Front / Send to Back (the order of `def.controls` is the z-order). */
export function reorder(def: FormDef, ids: string[], where: 'front' | 'back'): void {
  const set = new Set(ids);
  const moving = def.controls.filter(c => set.has(c.id));
  const rest = def.controls.filter(c => !set.has(c.id));
  def.controls = where === 'front' ? [...rest, ...moving] : [...moving, ...rest];
}

/** Deletes controls; a control takes its attached label and its children (option group buttons, tab pages) with it. */
export function deleteControls(def: FormDef, ids: string[]): void {
  const gone = new Set<string>();
  const add = (id: string) => {
    if (gone.has(id)) return;
    gone.add(id);
    for (const c of def.controls) if (c.attachedTo === id || c.parentId === id) add(c.id);
  };
  ids.forEach(add);
  def.controls = def.controls.filter(c => !gone.has(c.id));
}

/** Moves (dx, dy) or, with `resize`, changes the size of the controls by (dx, dy). Arrow keys. */
export function nudge(def: FormDef, ids: string[], dx: number, dy: number, resize: boolean): void {
  if (!resize) { moveControls(def, ids, dx, dy); return; }
  for (const id of ids) {
    const c = byId(def, id);
    if (!c) continue;
    c.width = Math.max(0, c.width + dx);
    c.height = Math.max(0, c.height + dy);
  }
}

// -- clipboard -------------------------------------------------------------------------------------------------------

/** What Copy puts on the designer's clipboard: deep copies of the controls (with labels and children). */
export interface ControlClip { controls: FormControl[] }

export function copyControls(def: FormDef, ids: string[]): ControlClip {
  const set = new Set(moveSet(def, ids));
  return { controls: structuredClone(def.controls.filter(c => set.has(c.id))) };
}

/** Pastes a clip into `kind`: fresh ids and names, offset by (dx, dy). Returns the new controls. */
export function pasteControls(def: FormDef, clip: ControlClip, kind: SectionKind, dx: number, dy: number): FormControl[] {
  const ids = new Map<string, string>();
  const out: FormControl[] = [];
  for (const src of clip.controls) {
    const c: FormControl = structuredClone(src);
    c.id = newId(def);
    ids.set(src.id, c.id);
    // a bound control keeps its field name only while it is free
    c.name = nameFree(def, src.name) ? src.name : nextControlName(def, c.type);
    c.section = kind;
    c.left = Math.max(0, c.left + dx);
    c.top = Math.max(0, c.top + dy);
    def.controls.push(c);
    out.push(c);
  }
  for (const c of out) {
    if (c.attachedTo) { const n = ids.get(c.attachedTo); if (n) c.attachedTo = n; else delete c.attachedTo; }
    if (c.parentId) c.parentId = ids.get(c.parentId) ?? null;
  }
  growToFit(def, kind);
  return out;
}

// -- undo ------------------------------------------------------------------------------------------------------------

/** Undo for the designer: snapshots of the whole form before each change (forms are small). */
export class UndoStack {
  private stack: string[] = [];
  constructor(private readonly limit = 30) {}
  get canUndo(): boolean { return this.stack.length > 0; }
  push(def: FormDef): void { this.pushJson(JSON.stringify(def)); }
  /** Pushes a snapshot taken before a change (JSON.stringify of the form). */
  pushJson(snap: string): void {
    if (this.stack[this.stack.length - 1] === snap) return;
    this.stack.push(snap);
    if (this.stack.length > this.limit) this.stack.shift();
  }
  /** The form as it was before the last change, or null. */
  pop(): FormDef | null {
    const s = this.stack.pop();
    return s ? (JSON.parse(s) as FormDef) : null;
  }
  clear(): void { this.stack = []; }
}

// -- generated layouts -----------------------------------------------------------------------------------------------

export type FormLayout = 'columnar' | 'tabular' | 'datasheet';

export interface BuildFormOptions {
  recordSource: string;
  fields: DesignField[];
  layout: FormLayout;
  /** The form's Caption (the Form Wizard's title); default the record source. */
  title?: string;
}

const MARGIN = 120;
const ROW_GAP = 60;

/**
 * A complete form over a record source, as AutoForm and the Form Wizard make it. Columnar (and Datasheet): one field per
 * row, labels on the left in one column, controls in the next. Tabular: labels side by side in the form header, the
 * controls in one row of the detail section, shown as continuous forms.
 */
export function buildForm(o: BuildFormOptions): FormDef {
  const def = newForm();
  def.props.RecordSource = o.recordSource;
  def.props.Caption = o.title ?? o.recordSource;
  if (o.layout === 'tabular') return buildTabular(def, o.fields);
  def.props.DefaultView = o.layout === 'datasheet' ? 'datasheet' : 'single';
  const labelW = Math.max(720, ...o.fields.map(f => textWidth(fieldCaption(f))));
  const ctlLeft = MARGIN + labelW + LABEL_GAP;
  let y = MARGIN;
  for (const f of o.fields) {
    const spec = controlForField(f);
    const [c, l] = addControl(def, spec.type, 'detail', { left: ctlLeft, top: y, width: spec.width, height: spec.height }, {
      field: f.name, labelCaption: fieldCaption(f), labelSide: 'left', props: spec.props,
    });
    l.left = MARGIN;
    l.width = labelW;
    y += Math.max(c.height, l.height) + ROW_GAP;
  }
  section(def, 'detail').height = Math.max(y + MARGIN - ROW_GAP, 1440);
  def.props.Width = Math.max(2880, ...def.controls.map(c => c.left + c.width + MARGIN));
  return def;
}

function buildTabular(def: FormDef, fields: DesignField[]): FormDef {
  def.props.DefaultView = 'continuous';
  const head = section(def, 'formHeader'), foot = section(def, 'formFooter');
  head.enabled = foot.enabled = true;
  foot.height = 0;
  let x = MARGIN;
  let rowH = DEFAULT_SIZE.TextBox.height;
  for (const f of fields) {
    const spec = controlForField(f);
    const height = spec.type === 'ListBox' ? DEFAULT_SIZE.TextBox.height : Math.min(spec.height, 720);
    const type = spec.type === 'ListBox' ? 'ComboBox' : spec.type;
    const caption = f.caption || f.name;
    const width = Math.max(spec.type === 'CheckBox' ? 600 : Math.min(spec.width, 2160), textWidth(caption));
    const [c] = addControl(def, type, 'detail', { left: x, top: ROW_GAP, width: type === 'CheckBox' ? DEFAULT_SIZE.CheckBox.width : width, height }, {
      field: f.name, noLabel: true, props: spec.props,
    });
    if (type === 'CheckBox') c.left = x + Math.round((width - c.width) / 2);
    addControl(def, 'Label', 'formHeader', { left: x, top: MARGIN, width, height: DEFAULT_SIZE.Label.height }, { props: { Caption: caption } });
    rowH = Math.max(rowH, height);
    x += width + ROW_GAP;
  }
  head.height = MARGIN + DEFAULT_SIZE.Label.height + ROW_GAP;
  section(def, 'detail').height = rowH + ROW_GAP * 2;
  def.props.Width = Math.max(x + MARGIN, 2880);
  return def;
}
