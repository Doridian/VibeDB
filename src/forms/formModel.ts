// The stored form: what Form Design edits (phase 5) and the form runtime opens (phase 6). A form is a vdb_objects row of
// kind 'form' whose data is `JSON.stringify(FormDef)`; `parseForm` reads it back, filling defaults, so older or partial
// JSON stays usable.
//
// Lengths are twips (1 px = 15 twips), as in VibeBasic. Colours are VB Longs (&HBBGGRR; negative = system colour, e.g.
// -2147483633 is the button face). Property names follow the classic database tool's property sheet (RecordSource,
// ControlSource, DefaultView ...); event properties hold '[Event Procedure]' (the handler is in the form's module) or ''.

import type { FontValue } from '@vb/model/types';

export const FORM_VERSION = 1;

export type SectionKind = 'formHeader' | 'pageHeader' | 'detail' | 'pageFooter' | 'formFooter';
/** Sections in display order. Header/footer pairs are switched on and off together (View > Form Header/Footer). */
export const SECTION_ORDER: readonly SectionKind[] = ['formHeader', 'pageHeader', 'detail', 'pageFooter', 'formFooter'];
export const SECTION_CAPTION: Record<SectionKind, string> = {
  formHeader: 'Form Header', pageHeader: 'Page Header', detail: 'Detail', pageFooter: 'Page Footer', formFooter: 'Form Footer',
};

export type FormControlType =
  | 'Label' | 'TextBox' | 'ComboBox' | 'ListBox' | 'CheckBox' | 'OptionButton' | 'ToggleButton' | 'OptionGroup'
  | 'CommandButton' | 'Image' | 'Line' | 'Rectangle' | 'Subform' | 'TabControl' | 'Page' | 'PageBreak';

export const EVENT_PROCEDURE = '[Event Procedure]';

export type DefaultView = 'single' | 'continuous' | 'datasheet';

/** Form-level properties. Every field is present after `parseForm`. */
export interface FormProps {
  Caption: string;
  /** A table name, a saved query name, or a SELECT statement (Jet SQL). '' = unbound form. */
  RecordSource: string;
  DefaultView: DefaultView;
  AllowFormView: boolean;
  AllowDatasheetView: boolean;
  AllowEdits: boolean;
  AllowDeletions: boolean;
  AllowAdditions: boolean;
  /** Opens on a new record, showing no existing ones. */
  DataEntry: boolean;
  RecordSelectors: boolean;
  NavigationButtons: boolean;
  DividingLines: boolean;
  ScrollBars: 'neither' | 'horizontal' | 'vertical' | 'both';
  AutoCenter: boolean;
  AutoResize: boolean;
  PopUp: boolean;
  Modal: boolean;
  BorderStyle: 'none' | 'thin' | 'sizable' | 'dialog';
  ControlBox: boolean;
  MinMaxButtons: boolean;
  CloseButton: boolean;
  /** Width of the form's sections (the design surface), twips. */
  Width: number;
  /** A WHERE condition (Jet SQL, no WHERE keyword) and whether it applies on open. */
  Filter: string;
  FilterOn: boolean;
  /** ORDER BY list (Jet SQL, no ORDER BY keyword). */
  OrderBy: string;
  OrderByOn: boolean;
  /** Record locking etc. are not modelled: SQLite is single-writer. */
  HasModule: boolean;
  /** Event properties (OnOpen, OnLoad, OnCurrent, BeforeUpdate ...): name → '[Event Procedure]' or ''. */
  events: Record<string, string>;
}

export interface FormSection {
  kind: SectionKind;
  /** Present in the form (header/footer pairs). The detail section always is. */
  enabled: boolean;
  height: number;
  visible: boolean;
  backColor: number;
  canGrow: boolean;
  canShrink: boolean;
  /** OnClick, OnDblClick, OnFormat-like section events: name → '[Event Procedure]' or ''. */
  events: Record<string, string>;
}

export interface FormControl {
  /** Stable id inside the form (selection, undo); not shown. */
  id: string;
  /** Unique (case-insensitive) within the form: Me!Name, the handler prefix (Name_Click). */
  name: string;
  type: FormControlType;
  section: SectionKind;
  /** The OptionGroup or TabControl Page that contains it, by id; null on the section. Coordinates stay section-relative. */
  parentId: string | null;
  /** A label attached to a control (it moves and is deleted with it, and shows the field's caption): the control's id.
   *  Absent for free-standing controls. */
  attachedTo?: string;
  left: number;
  top: number;
  width: number;
  height: number;
  /**
   * Everything else, by property-sheet name. Common ones (absent = the default of `controlDefaults(type)`):
   * Caption, ControlSource ('' unbound, 'FieldName' bound, '=expr' calculated), Format, DecimalPlaces, InputMask,
   * DefaultValue, ValidationRule, ValidationText, StatusBarText, ControlTipText, Visible, Enabled, Locked, TabStop,
   * TabIndex, BackStyle ('transparent'|'normal'), BackColor, ForeColor, BorderStyle ('transparent'|'solid'|'dashes'...),
   * BorderColor, BorderWidth, SpecialEffect ('flat'|'raised'|'sunken'|'etched'|'shadowed'|'chiseled'), Font (FontValue),
   * TextAlign ('general'|'left'|'center'|'right'), CanGrow, CanShrink;
   * ComboBox/ListBox: RowSourceType ('Table/Query'|'Value List'|'Field List'), RowSource, ColumnCount, ColumnHeads,
   * ColumnWidths ('0;1440' twips), BoundColumn, ListRows, ListWidth, LimitToList, AutoExpand;
   * OptionButton/CheckBox/ToggleButton inside an OptionGroup: OptionValue; OptionGroup: DefaultValue as for the group;
   * CommandButton: Caption, Picture, Default, Cancel, HyperlinkAddress;
   * Image: Picture (asset key or data URL), SizeMode ('clip'|'stretch'|'zoom');
   * Subform: SourceObject ('Form.Name' or a table/query name), LinkChildFields, LinkMasterFields ('A;B');
   * TabControl: Style ('tabs'|'buttons'|'none'); Page: Caption, PageIndex;
   * Line: LineSlant (false = top-left to bottom-right).
   * Event properties (OnClick, OnDblClick, BeforeUpdate, AfterUpdate, OnChange, OnEnter, OnExit, OnGotFocus,
   * OnLostFocus, OnKeyDown, OnKeyPress, OnNotInList ...) hold '[Event Procedure]' or ''.
   */
  props: Record<string, FormPropValue>;
}

export type FormPropValue = string | number | boolean | FontValue | null;

export interface FormDef {
  version: number;
  props: FormProps;
  sections: FormSection[];
  /** Back-to-front (z-order). */
  controls: FormControl[];
  /** The form's class module (Form_<name>), when props.HasModule. */
  code: string;
}

/** System colours as VB Longs. */
export const COLOR = {
  buttonFace: -2147483633,
  window: -2147483643,
  windowText: -2147483640,
  buttonText: -2147483630,
  white: 0xffffff,
  black: 0,
} as const;

export const DEFAULT_FONT: FontValue = { name: 'MS Sans Serif', size: 8, bold: false, italic: false, underline: false };

/** Default size (twips) a control gets when drawn with a click instead of a drag. */
export const DEFAULT_SIZE: Record<FormControlType, { width: number; height: number }> = {
  Label: { width: 1020, height: 240 }, TextBox: { width: 1440, height: 255 }, ComboBox: { width: 1440, height: 255 },
  ListBox: { width: 1440, height: 1080 }, CheckBox: { width: 260, height: 240 }, OptionButton: { width: 260, height: 240 },
  ToggleButton: { width: 720, height: 720 }, OptionGroup: { width: 1800, height: 1440 }, CommandButton: { width: 1440, height: 360 },
  Image: { width: 1440, height: 1440 }, Line: { width: 1440, height: 0 }, Rectangle: { width: 1440, height: 1080 },
  Subform: { width: 4320, height: 2160 }, TabControl: { width: 4320, height: 2880 }, Page: { width: 4200, height: 2520 },
  PageBreak: { width: 0, height: 0 },
};

/** The property defaults of a control type (what an absent prop means). */
export function controlDefaults(type: FormControlType): Record<string, FormPropValue> {
  const base: Record<string, FormPropValue> = {
    Visible: true, Enabled: true, Locked: false, TabStop: true, Font: { ...DEFAULT_FONT }, ForeColor: COLOR.windowText,
    ControlTipText: '', StatusBarText: '',
  };
  switch (type) {
    case 'Label': return { ...base, Caption: '', BackStyle: 'transparent', BackColor: COLOR.buttonFace, BorderStyle: 'transparent', SpecialEffect: 'flat', TextAlign: 'general', TabStop: false };
    case 'TextBox': return { ...base, ControlSource: '', Format: '', DecimalPlaces: 'Auto', InputMask: '', DefaultValue: '', ValidationRule: '', ValidationText: '', BackStyle: 'normal', BackColor: COLOR.white, BorderStyle: 'solid', SpecialEffect: 'sunken', TextAlign: 'general', CanGrow: false, CanShrink: false };
    case 'ComboBox': return { ...base, ControlSource: '', RowSourceType: 'Table/Query', RowSource: '', ColumnCount: 1, ColumnHeads: false, ColumnWidths: '', BoundColumn: 1, ListRows: 8, ListWidth: 'Auto', LimitToList: false, AutoExpand: true, DefaultValue: '', ValidationRule: '', ValidationText: '', Format: '', BackColor: COLOR.white, SpecialEffect: 'sunken' };
    case 'ListBox': return { ...base, ControlSource: '', RowSourceType: 'Table/Query', RowSource: '', ColumnCount: 1, ColumnHeads: false, ColumnWidths: '', BoundColumn: 1, DefaultValue: '', ValidationRule: '', ValidationText: '', BackColor: COLOR.white, SpecialEffect: 'sunken' };
    case 'CheckBox': case 'OptionButton': return { ...base, ControlSource: '', DefaultValue: '', OptionValue: 1, SpecialEffect: 'sunken', TripleState: false };
    case 'ToggleButton': return { ...base, ControlSource: '', Caption: '', DefaultValue: '', OptionValue: 1, TripleState: false };
    case 'OptionGroup': return { ...base, ControlSource: '', DefaultValue: '', ValidationRule: '', ValidationText: '', BackStyle: 'transparent', BackColor: COLOR.buttonFace, BorderStyle: 'solid', SpecialEffect: 'etched' };
    case 'CommandButton': return { ...base, Caption: '', Picture: '', Default: false, Cancel: false, ForeColor: COLOR.buttonText, HyperlinkAddress: '' };
    case 'Image': return { ...base, Picture: '', SizeMode: 'clip', BorderStyle: 'transparent', SpecialEffect: 'flat', TabStop: false };
    case 'Line': return { Visible: true, BorderStyle: 'solid', BorderColor: COLOR.black, BorderWidth: 0, LineSlant: false, SpecialEffect: 'flat' };
    case 'Rectangle': return { Visible: true, BackStyle: 'transparent', BackColor: COLOR.white, BorderStyle: 'solid', BorderColor: COLOR.black, BorderWidth: 0, SpecialEffect: 'flat' };
    case 'Subform': return { ...base, SourceObject: '', LinkChildFields: '', LinkMasterFields: '', SpecialEffect: 'flat', BorderStyle: 'solid', CanGrow: false, CanShrink: false };
    case 'TabControl': return { ...base, Style: 'tabs', BackStyle: 'normal' };
    case 'Page': return { Visible: true, Enabled: true, Caption: '', PageIndex: 0, Picture: '' };
    case 'PageBreak': return { Visible: true };
  }
}

/** A control's prop, or its type's default. */
export function prop<T extends FormPropValue>(c: FormControl, name: string): T {
  return (name in c.props ? c.props[name] : controlDefaults(c.type)[name]) as T;
}

/** The field a control is bound to, or null (unbound or calculated). */
export function boundField(c: FormControl): string | null {
  const src = c.props['ControlSource'];
  if (typeof src !== 'string' || !src || src.startsWith('=')) return null;
  return src.replace(/^\[(.*)\]$/, '$1');
}

/** The expression of a calculated control ('=expr' → 'expr'), or null. */
export function calculatedExpr(c: FormControl): string | null {
  const src = c.props['ControlSource'];
  return typeof src === 'string' && src.startsWith('=') ? src.slice(1) : null;
}

/** The form's class module name. */
export const formModuleName = (formName: string) => `Form_${formName}`;

export function defaultFormProps(): FormProps {
  return {
    Caption: '', RecordSource: '', DefaultView: 'single', AllowFormView: true, AllowDatasheetView: true,
    AllowEdits: true, AllowDeletions: true, AllowAdditions: true, DataEntry: false,
    RecordSelectors: true, NavigationButtons: true, DividingLines: true, ScrollBars: 'both',
    AutoCenter: false, AutoResize: true, PopUp: false, Modal: false, BorderStyle: 'sizable',
    ControlBox: true, MinMaxButtons: true, CloseButton: true, Width: 7200,
    Filter: '', FilterOn: false, OrderBy: '', OrderByOn: false, HasModule: false, events: {},
  };
}

export function defaultSection(kind: SectionKind): FormSection {
  return {
    kind, enabled: kind === 'detail', height: kind === 'detail' ? 3600 : 720, visible: true,
    backColor: COLOR.buttonFace, canGrow: false, canShrink: false, events: {},
  };
}

/** A new blank form (Form Design with no record source). */
export function newForm(): FormDef {
  return { version: FORM_VERSION, props: defaultFormProps(), sections: SECTION_ORDER.map(defaultSection), controls: [], code: '' };
}

/** Reads a stored form, filling every missing property with its default. Throws on JSON that is not a form. */
export function parseForm(json: string): FormDef {
  const raw = JSON.parse(json) as Partial<FormDef>;
  if (!raw || typeof raw !== 'object') throw new Error('Not a form');
  const props = { ...defaultFormProps(), ...(raw.props ?? {}) } as FormProps;
  props.events = { ...(raw.props?.events ?? {}) };
  const sections = SECTION_ORDER.map(kind => {
    const s = raw.sections?.find(x => x.kind === kind);
    return { ...defaultSection(kind), ...(s ?? {}), events: { ...(s?.events ?? {}) }, kind, enabled: kind === 'detail' ? true : !!s?.enabled };
  });
  const controls = (raw.controls ?? []).map(c => ({ ...c, parentId: c.parentId ?? null, props: { ...(c.props ?? {}) } }));
  return { version: FORM_VERSION, props, sections, controls, code: raw.code ?? '' };
}

export function serializeForm(f: FormDef): string {
  return JSON.stringify(f);
}

/** A section by kind, or by id for designs whose sections carry one (a report's `groupHeader0` ...). */
export function section(f: FormDef, kind: SectionKind | string): FormSection {
  return f.sections.find(s => ((s as { id?: string }).id ?? s.kind) === kind)!;
}

/** Controls of one section, back-to-front. */
export function controlsIn(f: FormDef, kind: SectionKind): FormControl[] {
  return f.controls.filter(c => c.section === kind);
}

/** A name not used by any control yet: `Text0`, `Text1` ... (the classic tool's naming: Text, Label, Combo, List, Check,
 *  Option, Toggle, Frame, Command, Image, Line, Box, Child, TabCtl, Page, PageBreak). */
export function nextControlName(f: FormDef, type: FormControlType): string {
  const prefix: Record<FormControlType, string> = {
    Label: 'Label', TextBox: 'Text', ComboBox: 'Combo', ListBox: 'List', CheckBox: 'Check', OptionButton: 'Option',
    ToggleButton: 'Toggle', OptionGroup: 'Frame', CommandButton: 'Command', Image: 'Image', Line: 'Line', Rectangle: 'Box',
    Subform: 'Child', TabControl: 'TabCtl', Page: 'Page', PageBreak: 'PageBreak',
  };
  const used = new Set(f.controls.map(c => c.name.toLowerCase()));
  for (let i = f.controls.length; ; i++) {
    const n = `${prefix[type]}${i}`;
    if (!used.has(n.toLowerCase())) return n;
  }
}
