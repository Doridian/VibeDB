import { describe, expect, it } from 'vitest';
import { EVENT_PROCEDURE, newForm, parseForm, section, serializeForm } from '../src/forms/formModel';
import {
  UndoStack, addControl, addFieldControls, alignControls, buildForm, controlForField, copyControls, deleteControls, labelOf,
  moveSet, nudge, pasteControls, reorder, resizeRect, sizeControls,
} from '../src/forms/design/designOps';
import { EVENT_SIGNATURES, controlEvents, ensureEventProc, eventProcName, findProc } from '../src/forms/design/eventProcs';
import { controlPropDefs, formatLength, parseColor, parseLength, propDefs, readProp, writeProp } from '../src/forms/design/propertyDefs';

const rect = (left: number, top: number, width = 1440, height = 255) => ({ left, top, width, height });

describe('controls and labels', () => {
  it('a text box gets an attached label to its left, named after the control', () => {
    const f = newForm();
    const [t, l] = addControl(f, 'TextBox', 'detail', rect(2000, 300));
    expect(t.name).toBe('Text0');
    expect(l.type).toBe('Label');
    expect(l.attachedTo).toBe(t.id);
    expect(l.props['Caption']).toBe('Text0:');
    expect(l.left + l.width).toBeLessThan(t.left);
    expect(labelOf(f, t.id)).toBe(l);
  });

  it('a check box label goes to the right; no room on the left moves the control', () => {
    const f = newForm();
    const [c, l] = addControl(f, 'CheckBox', 'detail', rect(100, 100, 260, 240));
    expect(l.left).toBeGreaterThan(c.left + c.width);
    const [t, tl] = addControl(f, 'TextBox', 'detail', rect(0, 600), { field: 'City' });
    expect(t.name).toBe('City');
    expect(t.props['ControlSource']).toBe('City');
    expect(tl.left).toBe(0);
    expect(t.left).toBeGreaterThan(tl.width);
  });

  it('label and control move together; delete takes the label along', () => {
    const f = newForm();
    const [t, l] = addControl(f, 'TextBox', 'detail', rect(2000, 300));
    expect(moveSet(f, [l.id]).sort()).toEqual([t.id, l.id].sort());
    nudge(f, moveSet(f, [t.id]), 60, 0, false);
    expect(t.left).toBe(2060);
    deleteControls(f, [t.id]);
    expect(f.controls).toHaveLength(0);
  });

  it('fields become the right controls', () => {
    expect(controlForField({ name: 'Done', type: 'yesno' }).type).toBe('CheckBox');
    expect(controlForField({ name: 'Notes', type: 'memo' }).height).toBeGreaterThan(255);
    const combo = controlForField({ name: 'CategoryID', type: 'number', lookup: { displayControl: 'combobox', rowSourceType: 'table', rowSource: 'SELECT ID, Name FROM Categories', columnCount: 2, boundColumn: 1, columnWidths: '0;1440' } });
    expect(combo.type).toBe('ComboBox');
    expect(combo.props).toMatchObject({ RowSourceType: 'Table/Query', RowSource: 'SELECT ID, Name FROM Categories', ColumnCount: 2, ColumnWidths: '0;1440' });
    const f = newForm();
    const made = addFieldControls(f, 'detail', [{ name: 'Name', type: 'text', caption: 'Full Name' }, { name: 'Active', type: 'yesno' }], 1440, 120);
    expect(made.filter(c => c.type !== 'Label').map(c => c.type)).toEqual(['TextBox', 'CheckBox']);
    expect(made.find(c => c.type === 'Label')!.props['Caption']).toBe('Full Name:');
  });
});

describe('Format menu', () => {
  it('aligns and sizes', () => {
    const f = newForm();
    const a = addControl(f, 'Rectangle', 'detail', rect(100, 100, 500, 300))[0];
    const b = addControl(f, 'Rectangle', 'detail', rect(400, 900, 800, 600))[0];
    alignControls(f, [a.id, b.id], 'left');
    expect([a.left, b.left]).toEqual([100, 100]);
    alignControls(f, [a.id, b.id], 'right');
    expect(a.left + a.width).toBe(b.left + b.width);
    alignControls(f, [a.id, b.id], 'bottom');
    expect(a.top + a.height).toBe(1500);
    sizeControls(f, [a.id, b.id], 'tallest');
    expect(a.height).toBe(600);
    sizeControls(f, [a.id, b.id], 'widest');
    expect(a.width).toBe(800);
    sizeControls(f, [a.id, b.id], 'narrowest');
    expect(b.width).toBe(800);
  });

  it('bring to front / send to back reorder the z-order', () => {
    const f = newForm();
    const a = addControl(f, 'Rectangle', 'detail', rect(0, 0))[0];
    const b = addControl(f, 'Rectangle', 'detail', rect(0, 0))[0];
    reorder(f, [a.id], 'front');
    expect(f.controls.map(c => c.id)).toEqual([b.id, a.id]);
    reorder(f, [a.id], 'back');
    expect(f.controls.map(c => c.id)).toEqual([a.id, b.id]);
  });

  it('resizes from a handle without going negative', () => {
    expect(resizeRect(rect(100, 100, 300, 300), 'se', 60, 120)).toEqual(rect(100, 100, 360, 420));
    expect(resizeRect(rect(100, 100, 300, 300), 'w', 1000, 0).width).toBe(0);
    expect(resizeRect(rect(100, 100, 300, 300), 'n', 0, -50, 60)).toEqual(rect(100, 60, 300, 340));
  });
});

describe('clipboard and undo', () => {
  it('pastes copies with new ids and names, labels re-attached', () => {
    const f = newForm();
    const [t] = addControl(f, 'TextBox', 'detail', rect(2000, 300), { field: 'City' });
    const clip = copyControls(f, [t.id]);
    const made = pasteControls(f, clip, 'detail', 120, 120);
    expect(made).toHaveLength(2);
    const copy = made.find(c => c.type === 'TextBox')!;
    expect(copy.name).not.toBe('City');
    expect(copy.id).not.toBe(t.id);
    expect(made.find(c => c.type === 'Label')!.attachedTo).toBe(copy.id);
    expect(copy.props['ControlSource']).toBe('City');
  });

  it('undo restores the snapshot before a change', () => {
    const f = newForm();
    const u = new UndoStack(2);
    u.push(f);
    addControl(f, 'Label', 'detail', rect(0, 0));
    const back = u.pop()!;
    expect(back.controls).toHaveLength(0);
    expect(u.canUndo).toBe(false);
  });
});

describe('AutoForm and Form Wizard layouts', () => {
  const fields = [{ name: 'ID', type: 'autonumber' as const }, { name: 'CompanyName', type: 'text' as const, caption: 'Company' }, { name: 'Active', type: 'yesno' as const }];

  it('columnar: labels in one column on the left, controls in the next, one per row', () => {
    const f = buildForm({ recordSource: 'Customers', fields, layout: 'columnar' });
    expect(f.props.RecordSource).toBe('Customers');
    expect(f.props.DefaultView).toBe('single');
    const ctls = f.controls.filter(c => c.type !== 'Label');
    const labels = f.controls.filter(c => c.type === 'Label');
    expect(ctls.map(c => c.props['ControlSource'])).toEqual(['ID', 'CompanyName', 'Active']);
    expect(new Set(labels.map(l => l.left)).size).toBe(1);
    expect(new Set(ctls.map(c => c.left)).size).toBe(1);
    for (let i = 1; i < ctls.length; i++) expect(ctls[i].top).toBeGreaterThan(ctls[i - 1].top);
    expect(labels[1].props['Caption']).toBe('Company:');
    expect(labels.every(l => l.attachedTo)).toBe(true);
    expect(section(f, 'detail').height).toBeGreaterThanOrEqual(Math.max(...ctls.map(c => c.top + c.height)));
  });

  it('tabular: header labels over one detail row, continuous forms', () => {
    const f = buildForm({ recordSource: 'Customers', fields, layout: 'tabular', title: 'All Customers' });
    expect(f.props.DefaultView).toBe('continuous');
    expect(f.props.Caption).toBe('All Customers');
    expect(section(f, 'formHeader').enabled).toBe(true);
    const head = f.controls.filter(c => c.section === 'formHeader');
    const detail = f.controls.filter(c => c.section === 'detail');
    expect(head.map(c => c.props['Caption'])).toEqual(['ID', 'Company', 'Active']);
    expect(new Set(detail.map(c => c.top)).size).toBe(1);
    expect(detail.every(c => !labelOf(f, c.id))).toBe(true);
    // round trip through the stored form
    expect(parseForm(serializeForm(f)).controls).toHaveLength(6);
  });

  it('datasheet: the columnar layout shown as a datasheet', () => {
    expect(buildForm({ recordSource: 'Q', fields, layout: 'datasheet' }).props.DefaultView).toBe('datasheet');
  });
});

describe('event procedures', () => {
  it('names and signatures', () => {
    expect(eventProcName('Form', 'OnLoad')).toBe('Form_Load');
    expect(eventProcName('Text0', 'AfterUpdate')).toBe('Text0_AfterUpdate');
    expect(eventProcName('Unit Price', 'OnChange')).toBe('Unit_Price_Change');
    expect(EVENT_SIGNATURES.BeforeUpdate.params).toBe('Cancel As Integer');
    expect(EVENT_SIGNATURES.OnNotInList.params).toBe('NewData As String, Response As Integer');
    expect(EVENT_SIGNATURES.OnKeyDown.params).toBe('KeyCode As Integer, Shift As Integer');
    expect(controlEvents('ComboBox')).toContain('OnNotInList');
    expect(controlEvents('Line')).toEqual([]);
  });

  it('inserts a stub once and finds it again', () => {
    const a = ensureEventProc('', 'Form_Load', '');
    expect(a.created).toBe(true);
    expect(a.code).toBe('Option Compare Database\nOption Explicit\n\nPrivate Sub Form_Load()\n\nEnd Sub\n');
    expect(a.code.split('\n')[a.line - 2]).toBe('Private Sub Form_Load()');
    const b = ensureEventProc(a.code, 'Command1_Click', '');
    expect(b.code.split('\n')[b.line - 2]).toBe('Private Sub Command1_Click()');
    const c = ensureEventProc(b.code, 'form_load', '');
    expect(c.created).toBe(false);
    expect(c.code).toBe(b.code);
    expect(c.line).toBe(findProc(b.code, 'Form_Load') + 1);
    expect(findProc('Public Sub Combo2_NotInList(NewData As String, Response As Integer)\nEnd Sub', 'Combo2_NotInList')).toBe(1);
  });
});

describe('property sheet values', () => {
  it('lengths, colours', () => {
    expect(formatLength(1440)).toBe('1"');
    expect(formatLength(2160)).toBe('1.5"');
    expect(parseLength('1.5')).toBe(2160);
    expect(parseLength('1.5"')).toBe(2160);
    expect(parseLength('2.54cm')).toBe(1440);
    expect(parseLength('abc')).toBeNull();
    expect(parseColor('16777215')).toBe(16777215);
    expect(parseColor('&HFF&')).toBe(255);
    expect(parseColor('#ff0000')).toBe(255);
  });

  it('reads and writes the form, sections and controls', () => {
    const f = newForm();
    const form = { kind: 'form' as const };
    const dv = propDefs(f, form).find(d => d.name === 'DefaultView')!;
    expect(readProp(f, form, dv)).toBe('Single Form');
    expect(writeProp(f, form, dv, 'Continuous Forms')).toBeNull();
    expect(f.props.DefaultView).toBe('continuous');
    expect(writeProp(f, form, dv, 'nonsense')).toMatch(/list/);
    const load = propDefs(f, form).find(d => d.name === 'OnLoad')!;
    expect(writeProp(f, form, load, '[Event Procedure]')).toBeNull();
    expect(f.props.events.OnLoad).toBe(EVENT_PROCEDURE);
    expect(f.props.HasModule).toBe(true);

    const sec = { kind: 'section' as const, section: 'detail' as const };
    const h = propDefs(f, sec).find(d => d.name === 'Height')!;
    expect(writeProp(f, sec, h, '1')).toBeNull();
    expect(section(f, 'detail').height).toBe(1440);

    const [t] = addControl(f, 'TextBox', 'detail', rect(2000, 300));
    const [u] = addControl(f, 'TextBox', 'detail', rect(2000, 900));
    const one = { kind: 'controls' as const, ids: [t.id] };
    const name = controlPropDefs('TextBox').find(d => d.name === 'Name')!;
    expect(writeProp(f, one, name, u.name)).toMatch(/already/);
    expect(writeProp(f, one, name, 'txtCity')).toBeNull();
    expect(t.name).toBe('txtCity');
    const both = { kind: 'controls' as const, ids: [t.id, u.id] };
    expect(propDefs(f, both).some(d => d.name === 'Name')).toBe(false);
    const vis = propDefs(f, both).find(d => d.name === 'Visible')!;
    expect(writeProp(f, both, vis, 'No')).toBeNull();
    expect([t.props['Visible'], u.props['Visible']]).toEqual([false, false]);
    const bold = propDefs(f, both).find(d => d.name === 'FontBold')!;
    writeProp(f, one, bold, 'Yes');
    expect(readProp(f, both, bold)).toBe('');
    expect(readProp(f, one, bold)).toBe('Yes');
    const w = propDefs(f, both).find(d => d.name === 'Width')!;
    expect(readProp(f, both, w)).toBe('1"');
  });
});
