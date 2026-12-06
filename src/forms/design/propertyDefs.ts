// The property sheet's data: which properties the form, a section or a control type shows on which tab, how a value
// is displayed (Yes/No, inches, list labels) and how typed text is read back. DOM-free.

import type { FontValue } from '@vb/model/types';
import {
  DEFAULT_FONT, EVENT_PROCEDURE, prop, section, type FormControl, type FormControlType, type FormDef, type FormPropValue,
  type FormProps, type FormSection,
} from '../formModel';
import { FORM_EVENTS, SECTION_EVENTS, controlEvents } from './eventProcs';

export type PropTab = 'format' | 'data' | 'event' | 'other';
export const TABS: { id: PropTab | 'all'; label: string }[] = [
  { id: 'format', label: 'Format' }, { id: 'data', label: 'Data' }, { id: 'event', label: 'Event' }, { id: 'other', label: 'Other' }, { id: 'all', label: 'All' },
];

export type PropKind =
  | 'text' | 'bool' | 'enum' | 'length' | 'int' | 'color' | 'event'
  /** Text with a dropdown of tables and queries. */
  | 'recordSource'
  /** Text with a dropdown of the record source's fields. */
  | 'controlSource';

export interface PropDef {
  name: string;
  label: string;
  tab: PropTab;
  kind: PropKind;
  /** enum: stored value → shown label. */
  items?: [string, string][];
  /** A `...` button opens the Expression Builder on this (text) property. */
  expression?: boolean;
}

/** What the `...` button of a property opens: the Expression Builder, the Query Builder, the colour dialog; null: none
 *  (event properties have their own Build). */
export function builderOf(d: PropDef): 'expression' | 'query' | 'color' | null {
  if (d.kind === 'color') return 'color';
  if (d.kind === 'recordSource') return 'query';
  if (d.kind === 'controlSource' || d.expression) return 'expression';
  return null;
}

/** What the property sheet shows: the form, one section, or the selected controls. */
/** A section id (a form's SectionKind, a report's 'groupHeader0' ...). */
type SectionKind = string;
export type Target = { kind: 'form' } | { kind: 'section'; section: SectionKind } | { kind: 'controls'; ids: string[] };

const YES = 'Yes', NO = 'No';

const p = (name: string, tab: PropTab, kind: PropKind, label?: string, items?: [string, string][]): PropDef =>
  ({ name, tab, kind, label: label ?? spaced(name), items });

/** "RecordSource" → "Record Source", "OnClick" → "On Click". */
export function spaced(name: string): string {
  return name.replace(/([a-z])([A-Z])/g, '$1 $2');
}

const SPECIAL_EFFECT: [string, string][] = [['flat', 'Flat'], ['raised', 'Raised'], ['sunken', 'Sunken'], ['etched', 'Etched'], ['shadowed', 'Shadowed'], ['chiseled', 'Chiseled']];
const BACK_STYLE: [string, string][] = [['transparent', 'Transparent'], ['normal', 'Normal']];
const BORDER_STYLE: [string, string][] = [['transparent', 'Transparent'], ['solid', 'Solid'], ['dashes', 'Dashes'], ['shortDashes', 'Short Dashes'], ['dots', 'Dots'], ['sparseDots', 'Sparse Dots'], ['dashDot', 'Dash Dot'], ['dashDotDot', 'Dash Dot Dot']];
const TEXT_ALIGN: [string, string][] = [['general', 'General'], ['left', 'Left'], ['center', 'Center'], ['right', 'Right']];
const FONT_NAMES = ['MS Sans Serif', 'Arial', 'Times New Roman', 'Courier New', 'Tahoma', 'Verdana', 'Comic Sans MS', 'System'];

const FORM_PROPS: PropDef[] = [
  p('Caption', 'format', 'text'),
  p('DefaultView', 'format', 'enum', undefined, [['single', 'Single Form'], ['continuous', 'Continuous Forms'], ['datasheet', 'Datasheet']]),
  p('AllowFormView', 'format', 'bool'), p('AllowDatasheetView', 'format', 'bool'),
  p('ScrollBars', 'format', 'enum', undefined, [['neither', 'Neither'], ['horizontal', 'Horizontal Only'], ['vertical', 'Vertical Only'], ['both', 'Both']]),
  p('RecordSelectors', 'format', 'bool'), p('NavigationButtons', 'format', 'bool'), p('DividingLines', 'format', 'bool'),
  p('AutoResize', 'format', 'bool'), p('AutoCenter', 'format', 'bool'),
  p('BorderStyle', 'format', 'enum', undefined, [['none', 'None'], ['thin', 'Thin'], ['sizable', 'Sizable'], ['dialog', 'Dialog']]),
  p('ControlBox', 'format', 'bool'), p('MinMaxButtons', 'format', 'bool', 'Min Max Buttons'), p('CloseButton', 'format', 'bool'),
  p('Width', 'format', 'length'),
  p('RecordSource', 'data', 'recordSource'), p('Filter', 'data', 'text'), p('OrderBy', 'data', 'text'),
  p('AllowEdits', 'data', 'bool'), p('AllowDeletions', 'data', 'bool'), p('AllowAdditions', 'data', 'bool'), p('DataEntry', 'data', 'bool'),
  ...FORM_EVENTS.map(e => p(e, 'event', 'event')),
  p('PopUp', 'other', 'bool', 'Pop Up'), p('Modal', 'other', 'bool'), p('HasModule', 'other', 'bool'),
];

const SECTION_PROPS: PropDef[] = [
  p('Visible', 'format', 'bool'), p('Height', 'format', 'length'), p('BackColor', 'format', 'color'),
  p('CanGrow', 'format', 'bool'), p('CanShrink', 'format', 'bool'),
  ...SECTION_EVENTS.map(e => p(e, 'event', 'event')),
];

/** Every control property in sheet order, with the types that have it. */
const CONTROL_PROPS: [PropDef, FormControlType[] | '*'][] = [
  [p('Caption', 'format', 'text'), ['Label', 'CommandButton', 'ToggleButton', 'Page']],
  [p('Format', 'format', 'text'), ['TextBox', 'ComboBox']],
  [p('DecimalPlaces', 'format', 'text'), ['TextBox']],
  [p('Picture', 'format', 'text'), ['CommandButton', 'ToggleButton', 'Image', 'Page']],
  [p('SizeMode', 'format', 'enum', undefined, [['clip', 'Clip'], ['stretch', 'Stretch'], ['zoom', 'Zoom']]), ['Image']],
  [p('ColumnCount', 'format', 'int'), ['ComboBox', 'ListBox']],
  [p('ColumnHeads', 'format', 'bool'), ['ComboBox', 'ListBox']],
  [p('ColumnWidths', 'format', 'text'), ['ComboBox', 'ListBox']],
  [p('ListRows', 'format', 'int'), ['ComboBox']],
  [p('ListWidth', 'format', 'text'), ['ComboBox']],
  [p('Style', 'format', 'enum', undefined, [['tabs', 'Tabs'], ['buttons', 'Buttons'], ['none', 'None']]), ['TabControl']],
  [p('Visible', 'format', 'bool'), '*'],
  [p('Left', 'format', 'length'), '*'],
  [p('Top', 'format', 'length'), '*'],
  [p('Width', 'format', 'length'), '*'],
  [p('Height', 'format', 'length'), '*'],
  [p('BackStyle', 'format', 'enum', undefined, BACK_STYLE), ['Label', 'TextBox', 'OptionGroup', 'Rectangle', 'TabControl']],
  [p('BackColor', 'format', 'color'), ['Label', 'TextBox', 'ComboBox', 'ListBox', 'OptionGroup', 'Rectangle']],
  [p('SpecialEffect', 'format', 'enum', undefined, SPECIAL_EFFECT), ['Label', 'TextBox', 'ComboBox', 'ListBox', 'CheckBox', 'OptionButton', 'OptionGroup', 'Image', 'Line', 'Rectangle', 'Subform']],
  [p('BorderStyle', 'format', 'enum', undefined, BORDER_STYLE), ['Label', 'TextBox', 'OptionGroup', 'Image', 'Line', 'Rectangle', 'Subform']],
  [p('BorderColor', 'format', 'color'), ['Line', 'Rectangle']],
  [p('BorderWidth', 'format', 'int'), ['Line', 'Rectangle']],
  [p('LineSlant', 'format', 'enum', undefined, [['false', '\\'], ['true', '/']]), ['Line']],
  [p('ForeColor', 'format', 'color'), ['Label', 'TextBox', 'ComboBox', 'ListBox', 'CommandButton', 'ToggleButton']],
  [p('FontName', 'format', 'enum', undefined, FONT_NAMES.map(f => [f, f])), ['Label', 'TextBox', 'ComboBox', 'ListBox', 'CommandButton', 'ToggleButton', 'TabControl']],
  [p('FontSize', 'format', 'int'), ['Label', 'TextBox', 'ComboBox', 'ListBox', 'CommandButton', 'ToggleButton', 'TabControl']],
  [p('FontBold', 'format', 'bool'), ['Label', 'TextBox', 'ComboBox', 'ListBox', 'CommandButton', 'ToggleButton', 'TabControl']],
  [p('FontItalic', 'format', 'bool'), ['Label', 'TextBox', 'ComboBox', 'ListBox', 'CommandButton', 'ToggleButton', 'TabControl']],
  [p('FontUnderline', 'format', 'bool'), ['Label', 'TextBox', 'ComboBox', 'ListBox', 'CommandButton', 'ToggleButton', 'TabControl']],
  [p('TextAlign', 'format', 'enum', undefined, TEXT_ALIGN), ['Label', 'TextBox', 'ComboBox']],
  [p('CanGrow', 'format', 'bool'), ['TextBox', 'Subform']],
  [p('CanShrink', 'format', 'bool'), ['TextBox', 'Subform']],
  [p('ControlSource', 'data', 'controlSource'), ['TextBox', 'ComboBox', 'ListBox', 'CheckBox', 'OptionButton', 'ToggleButton', 'OptionGroup']],
  [p('SourceObject', 'data', 'text'), ['Subform']],
  [p('LinkChildFields', 'data', 'text'), ['Subform']],
  [p('LinkMasterFields', 'data', 'text'), ['Subform']],
  [p('InputMask', 'data', 'text'), ['TextBox']],
  [p('RowSourceType', 'data', 'enum', undefined, [['Table/Query', 'Table/Query'], ['Value List', 'Value List'], ['Field List', 'Field List']]), ['ComboBox', 'ListBox']],
  [p('RowSource', 'data', 'recordSource'), ['ComboBox', 'ListBox']],
  [p('BoundColumn', 'data', 'int'), ['ComboBox', 'ListBox']],
  [p('LimitToList', 'data', 'bool'), ['ComboBox']],
  [p('AutoExpand', 'data', 'bool'), ['ComboBox']],
  [p('OptionValue', 'data', 'int'), ['CheckBox', 'OptionButton', 'ToggleButton']],
  [{ ...p('DefaultValue', 'data', 'text'), expression: true }, ['TextBox', 'ComboBox', 'ListBox', 'CheckBox', 'OptionButton', 'ToggleButton', 'OptionGroup']],
  [{ ...p('ValidationRule', 'data', 'text'), expression: true }, ['TextBox', 'ComboBox', 'ListBox', 'OptionGroup']],
  [p('ValidationText', 'data', 'text'), ['TextBox', 'ComboBox', 'ListBox', 'OptionGroup']],
  [p('TripleState', 'data', 'bool'), ['CheckBox', 'OptionButton', 'ToggleButton']],
  [p('Enabled', 'data', 'bool'), ['TextBox', 'ComboBox', 'ListBox', 'CheckBox', 'OptionButton', 'ToggleButton', 'OptionGroup', 'CommandButton', 'Subform', 'TabControl', 'Page']],
  [p('Locked', 'data', 'bool'), ['TextBox', 'ComboBox', 'ListBox', 'CheckBox', 'OptionButton', 'ToggleButton', 'OptionGroup', 'Subform']],
  [p('__events__', 'event', 'event'), '*'],   // the type's events go here (controlPropDefs)
  [p('Name', 'other', 'text'), '*'],
  [p('StatusBarText', 'other', 'text'), ['TextBox', 'ComboBox', 'ListBox', 'CheckBox', 'OptionButton', 'ToggleButton', 'OptionGroup', 'CommandButton', 'Subform', 'TabControl', 'Page']],
  [p('TabStop', 'other', 'bool'), ['TextBox', 'ComboBox', 'ListBox', 'CheckBox', 'OptionButton', 'ToggleButton', 'OptionGroup', 'CommandButton', 'Subform', 'TabControl']],
  [p('TabIndex', 'other', 'int'), ['TextBox', 'ComboBox', 'ListBox', 'CheckBox', 'OptionButton', 'ToggleButton', 'OptionGroup', 'CommandButton', 'Subform', 'TabControl']],
  [p('ControlTipText', 'other', 'text', 'ControlTip Text'), ['Label', 'TextBox', 'ComboBox', 'ListBox', 'CheckBox', 'OptionButton', 'ToggleButton', 'OptionGroup', 'CommandButton', 'Image', 'Page']],
  [p('Default', 'other', 'bool'), ['CommandButton']],
  [p('Cancel', 'other', 'bool'), ['CommandButton']],
  [p('HyperlinkAddress', 'other', 'text'), ['CommandButton', 'Label', 'Image']],
  [p('PageIndex', 'other', 'int'), ['Page']],
];

/** The properties of one control type, in sheet order. */
export function controlPropDefs(type: FormControlType): PropDef[] {
  const out: PropDef[] = [];
  for (const [d, types] of CONTROL_PROPS) {
    if (d.name === '__events__') { out.push(...controlEvents(type).map(e => p(e, 'event', 'event'))); continue; }
    if (types === '*' || types.includes(type)) out.push(d);
  }
  if (type === 'Line' || type === 'PageBreak') return out.filter(d => !['Visible', 'Width', 'Height'].includes(d.name) || type === 'Line');
  return out;
}

const controlsOf = (def: FormDef, t: Target): FormControl[] =>
  t.kind === 'controls' ? t.ids.map(id => def.controls.find(c => c.id === id)).filter((c): c is FormControl => !!c) : [];

/** The properties shown for `t`; for several controls, the ones they all have (except Name). */
export function propDefs(def: FormDef, t: Target): PropDef[] {
  if (t.kind === 'form') return FORM_PROPS;
  if (t.kind === 'section') return SECTION_PROPS;
  const cs = controlsOf(def, t);
  if (!cs.length) return [];
  const first = controlPropDefs(cs[0].type);
  if (cs.length === 1) return first;
  const others = cs.slice(1).map(c => new Set(controlPropDefs(c.type).map(d => d.name)));
  return first.filter(d => d.name !== 'Name' && others.every(s => s.has(d.name)));
}

export const onTab = (defs: PropDef[], tab: PropTab | 'all'): PropDef[] => (tab === 'all' ? defs : defs.filter(d => d.tab === tab));

// -- reading ---------------------------------------------------------------------------------------------------------

/** Twips as the sheet shows them: inches with up to 4 decimals ("1.5\""). */
export function formatLength(twips: number): string {
  return `${Math.round((twips / 1440) * 10000) / 10000}"`;
}

/** Inches ("1.5", "1.5\"", "1.5in"), centimetres ("2cm") or twips ("720tw") → twips; null when not a length. */
export function parseLength(text: string): number | null {
  const m = /^\s*(-?\d*(?:[.,]\d+)?|-?\d+[.,]?)\s*("|in|cm|mm|tw|twips?)?\s*$/i.exec(text);
  if (!m || !m[1] || m[1] === '-') return null;
  const v = Number(m[1].replace(',', '.'));
  if (!Number.isFinite(v) || v < 0) return null;
  const unit = (m[2] ?? '"').toLowerCase();
  const tw = unit === 'cm' ? (v / 2.54) * 1440 : unit === 'mm' ? (v / 25.4) * 1440 : unit.startsWith('tw') ? v : v * 1440;
  return Math.round(tw);
}

export function parseBool(text: string): boolean | null {
  const t = text.trim().toLowerCase();
  if (['yes', 'true', '-1', 'on'].includes(t)) return true;
  if (['no', 'false', '0', 'off'].includes(t)) return false;
  return null;
}

/** A colour as typed: a VB Long ("16777215", "-2147483633") or hex ("&HFF0000", "#ff0000" as RGB). */
export function parseColor(text: string): number | null {
  const t = text.trim();
  if (/^-?\d+$/.test(t)) return Number(t);
  let m = /^&H([0-9a-f]{1,8})&?$/i.exec(t);
  if (m) return parseInt(m[1], 16) | 0;
  m = /^#([0-9a-f]{6})$/i.exec(t);
  if (m) { const n = parseInt(m[1], 16); return ((n & 0xff) << 16) | (n & 0xff00) | ((n >> 16) & 0xff); }
  return null;
}

function fontOf(c: FormControl): FontValue {
  return { ...DEFAULT_FONT, ...((prop<FontValue>(c, 'Font') ?? {}) as Partial<FontValue>) };
}

/** The raw value of a property of one object. */
function rawValue(def: FormDef, t: Target, c: FormControl | null, name: string): FormPropValue | undefined {
  if (t.kind === 'form') {
    if (name in def.props && name !== 'events') return def.props[name as keyof FormProps] as FormPropValue;
    return def.props.events[name] ?? '';
  }
  if (t.kind === 'section') {
    const s = section(def, t.section);
    switch (name) {
      case 'Visible': return s.visible;
      case 'Height': return s.height;
      case 'BackColor': return s.backColor;
      case 'CanGrow': return s.canGrow;
      case 'CanShrink': return s.canShrink;
      default: return s.events[name] ?? '';
    }
  }
  if (!c) return undefined;
  switch (name) {
    case 'Name': return c.name;
    case 'Left': return c.left;
    case 'Top': return c.top;
    case 'Width': return c.width;
    case 'Height': return c.height;
    case 'FontName': return fontOf(c).name;
    case 'FontSize': return fontOf(c).size;
    case 'FontBold': return fontOf(c).bold;
    case 'FontItalic': return fontOf(c).italic;
    case 'FontUnderline': return fontOf(c).underline;
    case 'LineSlant': return String(!!prop(c, 'LineSlant'));
  }
  const v = prop<FormPropValue>(c, name);
  return v === undefined ? '' : v;
}

/** A value as the sheet shows it. */
export function displayValue(d: PropDef, v: FormPropValue | undefined): string {
  if (v === undefined || v === null) return '';
  switch (d.kind) {
    case 'bool': return v ? YES : NO;
    case 'length': return typeof v === 'number' ? formatLength(v) : String(v);
    case 'enum': return d.items?.find(([k]) => k === String(v))?.[1] ?? String(v);
    default: return typeof v === 'object' ? '' : String(v);
  }
}

/** The text of a property for `t`; '' when several controls disagree. */
export function readProp(def: FormDef, t: Target, d: PropDef): string {
  if (t.kind !== 'controls') return displayValue(d, rawValue(def, t, null, d.name));
  const vals = controlsOf(def, t).map(c => displayValue(d, rawValue(def, t, c, d.name)));
  return vals.length && vals.every(v => v === vals[0]) ? vals[0] : '';
}

// -- writing ---------------------------------------------------------------------------------------------------------

/** Typed text → the value to store, or an error message. */
export function parseValue(d: PropDef, text: string): { value: FormPropValue } | { error: string } {
  switch (d.kind) {
    case 'bool': {
      const b = parseBool(text);
      return b === null ? { error: 'Enter Yes or No.' } : { value: b };
    }
    case 'length': {
      const v = parseLength(text);
      return v === null ? { error: `The value you entered isn't valid for the ${d.label} property. Enter a length such as 1.5" or 2cm.` } : { value: v };
    }
    case 'int': {
      const t = text.trim();
      if (t === '') return d.name === 'TabIndex' ? { error: 'Enter a number.' } : { value: '' };
      if (!/^-?\d+$/.test(t)) return { error: `The value you entered isn't valid for the ${d.label} property. Enter a whole number.` };
      return { value: Number(t) };
    }
    case 'color': {
      const v = parseColor(text);
      return v === null ? { error: 'Enter a color number, such as 16777215 for white.' } : { value: v };
    }
    case 'enum': {
      const t = text.trim().toLowerCase();
      const hit = d.items?.find(([k, l]) => l.toLowerCase() === t || k.toLowerCase() === t);
      return hit ? { value: hit[0] } : { error: `The value you entered isn't one of the choices in the list.` };
    }
    case 'event': {
      const t = text.trim();
      if (!t) return { value: '' };
      if (t.toLowerCase() === EVENT_PROCEDURE.toLowerCase() || t.toLowerCase() === 'event procedure') return { value: EVENT_PROCEDURE };
      if (t.startsWith('=')) return { value: t };   // =FunctionName() as in the classic tool
      return { error: 'Choose [Event Procedure] or enter an expression starting with =.' };
    }
    default: return { value: text };
  }
}

const NAME_RE = /^[^.!`[\]\x00-\x1f]{1,64}$/;   // eslint-disable-line no-control-regex

/**
 * Stores typed text into `t`'s property. Returns an error message (nothing changed) or null. Several selected controls
 * all get the value.
 */
export function writeProp(def: FormDef, t: Target, d: PropDef, text: string): string | null {
  const parsed = parseValue(d, text);
  if ('error' in parsed) return parsed.error;
  const v = parsed.value;
  if (t.kind === 'form') {
    if (d.kind === 'event') { def.props.events[d.name] = String(v); if (v === EVENT_PROCEDURE) def.props.HasModule = true; return null; }
    if (d.name === 'Width' && typeof v === 'number') {
      const need = Math.max(0, ...def.controls.map(c => c.left + c.width));
      def.props.Width = Math.min(31680, Math.max(v, need));
      return null;
    }
    (def.props as unknown as Record<string, FormPropValue>)[d.name] = v;
    return null;
  }
  if (t.kind === 'section') {
    const s: FormSection = section(def, t.section);
    switch (d.name) {
      case 'Visible': s.visible = !!v; break;
      case 'Height': {
        const need = Math.max(0, ...def.controls.filter(c => c.section === t.section).map(c => c.top + c.height));
        s.height = Math.min(31680, Math.max(Number(v), need));
        break;
      }
      case 'BackColor': s.backColor = Number(v); break;
      case 'CanGrow': s.canGrow = !!v; break;
      case 'CanShrink': s.canShrink = !!v; break;
      default:
        s.events[d.name] = String(v);
        if (v === EVENT_PROCEDURE) def.props.HasModule = true;
    }
    return null;
  }
  const cs = controlsOf(def, t);
  if (d.name === 'Name') {
    const name = String(v).trim();
    if (!NAME_RE.test(name) || name.startsWith(' ')) return `'${name}' isn't a valid name. Names can't contain . ! \` [ ] or start with a space.`;
    if (def.controls.some(c => c !== cs[0] && c.name.toLowerCase() === name.toLowerCase())) return `There is already an object named '${name}' on this form.`;
    cs[0].name = name;
    return null;
  }
  for (const c of cs) {
    switch (d.name) {
      case 'Left': c.left = Number(v); break;
      case 'Top': c.top = Number(v); break;
      case 'Width': c.width = Number(v); break;
      case 'Height': c.height = Number(v); break;
      case 'FontName': case 'FontSize': case 'FontBold': case 'FontItalic': case 'FontUnderline': {
        const f = fontOf(c);
        const key = ({ FontName: 'name', FontSize: 'size', FontBold: 'bold', FontItalic: 'italic', FontUnderline: 'underline' } as const)[d.name];
        if (key === 'size' && (typeof v !== 'number' || v < 1 || v > 127)) return 'Enter a font size from 1 to 127.';
        (f as unknown as Record<string, unknown>)[key] = v;
        c.props['Font'] = f;
        break;
      }
      case 'LineSlant': c.props['LineSlant'] = v === 'true'; break;
      default:
        c.props[d.name] = v;
        if (d.kind === 'event' && v === EVENT_PROCEDURE) def.props.HasModule = true;
    }
  }
  return null;
}
