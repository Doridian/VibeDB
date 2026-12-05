// Event properties and their procedures: which events a form, section or control has (in the property sheet's order),
// the VBA signature of each handler, and inserting a handler stub into the form's module text.

import type { FormControlType, SectionKind } from '../formModel';

/** Event property → the event's name in a procedure name (Text0_<Event>) and its parameter list. */
export const EVENT_SIGNATURES: Record<string, { event: string; params: string }> = {
  OnCurrent: { event: 'Current', params: '' },
  BeforeInsert: { event: 'BeforeInsert', params: 'Cancel As Integer' },
  AfterInsert: { event: 'AfterInsert', params: '' },
  BeforeUpdate: { event: 'BeforeUpdate', params: 'Cancel As Integer' },
  AfterUpdate: { event: 'AfterUpdate', params: '' },
  OnDirty: { event: 'Dirty', params: 'Cancel As Integer' },
  OnDelete: { event: 'Delete', params: 'Cancel As Integer' },
  BeforeDelConfirm: { event: 'BeforeDelConfirm', params: 'Cancel As Integer, Response As Integer' },
  AfterDelConfirm: { event: 'AfterDelConfirm', params: 'Status As Integer' },
  OnOpen: { event: 'Open', params: 'Cancel As Integer' },
  OnLoad: { event: 'Load', params: '' },
  OnResize: { event: 'Resize', params: '' },
  OnUnload: { event: 'Unload', params: 'Cancel As Integer' },
  OnClose: { event: 'Close', params: '' },
  OnActivate: { event: 'Activate', params: '' },
  OnDeactivate: { event: 'Deactivate', params: '' },
  OnGotFocus: { event: 'GotFocus', params: '' },
  OnLostFocus: { event: 'LostFocus', params: '' },
  OnClick: { event: 'Click', params: '' },
  OnDblClick: { event: 'DblClick', params: 'Cancel As Integer' },
  OnMouseDown: { event: 'MouseDown', params: 'Button As Integer, Shift As Integer, X As Single, Y As Single' },
  OnMouseMove: { event: 'MouseMove', params: 'Button As Integer, Shift As Integer, X As Single, Y As Single' },
  OnMouseUp: { event: 'MouseUp', params: 'Button As Integer, Shift As Integer, X As Single, Y As Single' },
  OnKeyDown: { event: 'KeyDown', params: 'KeyCode As Integer, Shift As Integer' },
  OnKeyUp: { event: 'KeyUp', params: 'KeyCode As Integer, Shift As Integer' },
  OnKeyPress: { event: 'KeyPress', params: 'KeyAscii As Integer' },
  OnError: { event: 'Error', params: 'DataErr As Integer, Response As Integer' },
  OnFilter: { event: 'Filter', params: 'FilterType As Integer, Cancel As Integer' },
  OnApplyFilter: { event: 'ApplyFilter', params: 'Cancel As Integer, ApplyType As Integer' },
  OnTimer: { event: 'Timer', params: '' },
  OnChange: { event: 'Change', params: '' },
  OnEnter: { event: 'Enter', params: '' },
  OnExit: { event: 'Exit', params: 'Cancel As Integer' },
  OnNotInList: { event: 'NotInList', params: 'NewData As String, Response As Integer' },
  OnUpdated: { event: 'Updated', params: 'Code As Integer' },
};

const MOUSE = ['OnMouseDown', 'OnMouseMove', 'OnMouseUp'];
const KEYS = ['OnKeyDown', 'OnKeyUp', 'OnKeyPress'];
const FOCUS = ['OnEnter', 'OnExit', 'OnGotFocus', 'OnLostFocus'];
const CLICKS = ['OnClick', 'OnDblClick'];

export const FORM_EVENTS = [
  'OnCurrent', 'BeforeInsert', 'AfterInsert', 'BeforeUpdate', 'AfterUpdate', 'OnDirty', 'OnDelete', 'BeforeDelConfirm',
  'AfterDelConfirm', 'OnOpen', 'OnLoad', 'OnResize', 'OnUnload', 'OnClose', 'OnActivate', 'OnDeactivate', 'OnGotFocus',
  'OnLostFocus', ...CLICKS, ...MOUSE, ...KEYS, 'OnError', 'OnFilter', 'OnApplyFilter', 'OnTimer',
];
export const SECTION_EVENTS = [...CLICKS, ...MOUSE];

/** The event properties of a control type, in the property sheet's order. */
export function controlEvents(type: FormControlType): string[] {
  switch (type) {
    case 'TextBox': return ['BeforeUpdate', 'AfterUpdate', 'OnChange', ...FOCUS, ...CLICKS, ...MOUSE, ...KEYS];
    case 'ComboBox': return ['BeforeUpdate', 'AfterUpdate', 'OnChange', 'OnNotInList', ...FOCUS, ...CLICKS, ...MOUSE, ...KEYS];
    case 'ListBox': case 'CheckBox': case 'OptionButton': case 'ToggleButton':
      return ['BeforeUpdate', 'AfterUpdate', ...FOCUS, ...CLICKS, ...MOUSE, ...KEYS];
    case 'OptionGroup': return ['BeforeUpdate', 'AfterUpdate', 'OnEnter', 'OnExit', ...CLICKS, ...MOUSE];
    case 'CommandButton': return [...FOCUS, ...CLICKS, ...MOUSE, ...KEYS];
    case 'Label': case 'Image': case 'Rectangle': case 'Page': return [...CLICKS, ...MOUSE];
    case 'Subform': return ['OnEnter', 'OnExit'];
    case 'TabControl': return ['OnChange', ...CLICKS, ...MOUSE, ...KEYS];
    case 'Line': case 'PageBreak': return [];
  }
}

/** The object part of a section's procedure names (Detail_Click, FormHeader_Click, PageHeaderSection_Click). */
export const SECTION_OBJECT: Record<SectionKind, string> = {
  formHeader: 'FormHeader', pageHeader: 'PageHeaderSection', detail: 'Detail', pageFooter: 'PageFooterSection', formFooter: 'FormFooter',
};

/** The handler of an event property: `Form_Load`, `Command1_Click` ... (spaces in control names become underscores). */
export function eventProcName(objectName: string, eventProp: string): string {
  const sig = EVENT_SIGNATURES[eventProp];
  if (!sig) throw new Error(`Unknown event property ${eventProp}`);
  return `${objectName.replace(/[^A-Za-z0-9_]/g, '_')}_${sig.event}`;
}

/** The text a new form module starts with. */
export const NEW_FORM_MODULE = 'Option Compare Database\nOption Explicit\n';

/** 1-based line of the `Sub name(` header in `code`, or 0. */
export function findProc(code: string, name: string): number {
  const re = new RegExp(`^[ \\t]*(?:(?:Private|Public|Friend)[ \\t]+)?(?:Static[ \\t]+)?Sub[ \\t]+${name.replace(/[^\w]/g, '\\$&')}\\b`, 'i');
  const lines = code.split(/\r?\n/);
  const i = lines.findIndex(l => re.test(l));
  return i + 1;
}

/**
 * Makes sure `code` has `Private Sub <name>(<params>)` ... `End Sub`. Returns the new text and the 1-based line to put
 * the cursor on (the line after the header).
 */
export function ensureEventProc(code: string, name: string, params: string): { code: string; line: number; created: boolean } {
  const at = findProc(code, name);
  if (at) return { code, line: at + 1, created: false };
  let text = code.trim() ? code : NEW_FORM_MODULE;
  text = text.replace(/\s*$/, '\n');
  text += `\nPrivate Sub ${name}(${params})\n\nEnd Sub\n`;
  // the text ends with: header, blank line, End Sub, ''
  return { code: text, line: text.split('\n').length - 2, created: true };
}
