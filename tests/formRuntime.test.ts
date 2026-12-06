// @vitest-environment jsdom
// Forms in Form view: records, editing and saving, validation, new and deleted records, calculated controls, combo boxes,
// subforms, the event order and Me, running through the workspace's RunController with an AccessSession.
import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Backend } from '@vb/backend/backend';
import { vdbApiOver } from '../src/backend/vdbApi';
import { VdbFile } from '../src/db/vdbFile';
import { newForm, section, serializeForm, type FormControl, type FormDef } from '../src/forms/formModel';
import type { FormRuntime } from '../src/forms/run/formRuntime';
import { SchemaStore } from '../src/schema/schemaStore';
import { newField } from '../src/schema/types';
import { VbaWorkspace } from '../src/vba/vbaWorkspace';
import { NodeSqliteDb } from './support/nodeSqliteDb';
import { getCodeWindow } from '@vb/ide/codeWindow';

// jsdom has no layout; CodeMirror measures through Range rects
const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() {} };
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => rect as DOMRect;

const tick = () => new Promise(r => setTimeout(r, 0));
async function until(cond: () => boolean, what = 'condition'): Promise<void> {
  for (let i = 0; i < 2000 && !cond(); i++) await tick();
  if (!cond()) throw new Error(`timed out waiting for ${what}`);
}

let dir: string, vdb: VdbFile, ws: VbaWorkspace, out: string, dialogs: string[], answer: string;
let stopDialogs = false;

/** Answers message boxes: records their text and clicks `answer` (or the first button). */
async function dialogPump(): Promise<void> {
  while (!stopDialogs) {
    for (const o of document.querySelectorAll('.dlg98-overlay')) {
      if ((o as HTMLElement).dataset.seen) continue;
      (o as HTMLElement).dataset.seen = '1';
      dialogs.push((o.textContent ?? '').replace(/\s+/g, ' ').trim());
      const buttons = [...o.querySelectorAll('button')];
      (buttons.find(b => b.textContent?.trim() === answer) ?? buttons[0])?.click();
    }
    await new Promise(r => setTimeout(r, 2));
  }
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-form-'));
  document.body.innerHTML = '';
  vdb = await VdbFile.open(vdbApiOver(new NodeSqliteDb()), path.join(dir, 'Shop.vdb'));
  const schema = new SchemaStore(vdb);
  await schema.create({
    name: 'Categories', fields: [{ ...newField('CatID', 'autonumber') }, { ...newField('CatName', 'text'), size: 30, required: true }],
    indexes: [{ name: 'PrimaryKey', primary: true, fields: [{ name: 'CatID' }] }],
  });
  await schema.create({
    name: 'Items',
    fields: [
      { ...newField('ID', 'autonumber') },
      { ...newField('Name', 'text'), size: 40, required: true },
      { ...newField('Price', 'currency'), validationRule: '>=0', validationText: 'No negative prices.' },
      { ...newField('Qty', 'number'), numberSize: 'long', defaultValue: '5' },
      { ...newField('CatID', 'number'), numberSize: 'long' },
    ],
    indexes: [{ name: 'PrimaryKey', primary: true, fields: [{ name: 'ID' }] }],
  });
  await vdb.execute("INSERT INTO Categories (CatName) VALUES ('Tea'), ('Snacks')");
  await vdb.execute("INSERT INTO Items (Name, Price, Qty, CatID) VALUES ('Apple', 1.5, 10, 2), ('Banana', 0.5, 20, 2), ('Cherry', 3, 4, 1), ('Darjeeling', 6, 2, 1)");
  out = '';
  dialogs = [];
  answer = 'Yes';
  stopDialogs = false;
  void dialogPump();
  const mdi = document.body.appendChild(document.createElement('div'));
  ws = new VbaWorkspace({
    mdiHost: mdi, backend: new NodeSqliteDb() as unknown as Backend,
    immediate: () => ({ print: (t, nl) => { out += nl ? `${t}\n` : t; }, show() {}, focus() {} }),
    onError: e => { dialogs.push(`error: ${String(e)}`); },
  });
});
afterEach(async () => {
  await ws.unload();
  stopDialogs = true;
  await vdb.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

let seq = 0;
function ctl(type: FormControl['type'], name: string, props: FormControl['props'] = {}, o: Partial<FormControl> = {}): FormControl {
  return { id: `k${++seq}`, name, type, section: 'detail', parentId: null, left: 1200, top: 100 + seq * 300, width: 1800, height: 255, props, ...o };
}

function itemsForm(code = '', extra: FormControl[] = [], props: Partial<FormDef['props']> = {}): FormDef {
  const f = newForm();
  Object.assign(f.props, { RecordSource: 'Items', Caption: 'Items', ...props });
  f.controls = [
    ctl('TextBox', 'ID', { ControlSource: 'ID' }),
    ctl('TextBox', 'ItemName', { ControlSource: 'Name' }),
    ctl('TextBox', 'Price', { ControlSource: 'Price' }),
    ctl('TextBox', 'Qty', { ControlSource: 'Qty' }),
    ...extra,
  ];
  f.code = code;
  return f;
}

async function open(name: string, def: FormDef): Promise<FormRuntime> {
  await vdb.saveObject('form', name, serializeForm(def));
  await ws.load(vdb);
  await ws.openForm(name);
  await until(() => ws.openForms.length > 0 && ws.openForms[0].trace.includes('Form_Current'), 'the form to open');
  return ws.openForms[0];
}

/** Types into a control's field (as the user would: input events). */
function type(rt: FormRuntime, name: string, text: string): void {
  const el = rt.ctl(name)!.view!.inputEl as HTMLInputElement;
  el.value = text;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}
const settle = async () => { for (let i = 0; i < 20; i++) await tick(); };
const text = (rt: FormRuntime, name: string) => (rt.ctl(name)!.view!.inputEl as HTMLInputElement).value;
const events = (rt: FormRuntime, from = 0) => rt.trace.slice(from);

it('opens with Open, Load, Resize, Activate, Current and shows the first record', async () => {
  const rt = await open('Items', itemsForm());
  expect(events(rt).slice(0, 5)).toEqual(['Form_Open', 'Form_Load', 'Form_Resize', 'Form_Activate', 'Form_Current']);
  expect(text(rt, 'ItemName')).toBe('Apple');
  expect(text(rt, 'Price')).toBe('$1.50');
  expect(ws.mode).toBe('run');
});

it('navigates and fires Current on each move', async () => {
  const rt = await open('Items', itemsForm());
  const n = rt.trace.length;
  expect(await rt.goTo(2)).toBe(true);
  expect(text(rt, 'ItemName')).toBe('Cherry');
  expect(events(rt, n)).toEqual(['Form_Current']);
  await rt.goTo(rt.newRow);
  expect(rt.isNewRecord).toBe(true);
  expect(text(rt, 'Qty')).toBe('5');   // the field's Default Value
});

it('an edit makes the record dirty and is saved when moving on, in the classic event order', async () => {
  const rt = await open('Items', itemsForm());
  const n = rt.trace.length;
  type(rt, 'ItemName', 'Apricot');
  await settle();
  expect(rt.dirty).toBe(true);
  expect(document.querySelector('.vfr-selector.vfr-dirty')).not.toBeNull();
  rt.activeCtl = rt.ctl('ItemName')!;
  expect(await rt.goTo(1)).toBe(true);
  expect(events(rt, n)).toEqual(['Form_Dirty', 'ItemName_Change', 'ItemName_BeforeUpdate', 'ItemName_AfterUpdate', 'Form_BeforeUpdate', 'Form_AfterUpdate', 'Form_Current']);
  const r = await vdb.query('SELECT Name FROM Items WHERE ID = 1');
  expect(r.rows[0][0]).toBe('Apricot');
});

it('BeforeUpdate with Cancel keeps the record from being saved', async () => {
  const rt = await open('Items', itemsForm(`Option Compare Database
Private Sub Form_BeforeUpdate(Cancel As Integer)
  If Me!ItemName = "Nope" Then Cancel = True
End Sub
`));
  type(rt, 'ItemName', 'Nope');
  await settle();
  expect(await rt.goTo(1)).toBe(false);
  expect(rt.cur).toBe(0);
  expect((await vdb.query('SELECT Name FROM Items WHERE ID = 1')).rows[0][0]).toBe('Apple');
  rt.undoRecord();
  await settle();
  expect(rt.dirty).toBe(false);
  expect(await rt.goTo(1)).toBe(true);
});

it('checks field validation rules and required fields', async () => {
  const rt = await open('Items', itemsForm());
  type(rt, 'Price', '-3');
  await settle();
  rt.activeCtl = rt.ctl('Price')!;
  expect(await rt.goTo(1)).toBe(false);
  expect(dialogs.some(d => d.includes('No negative prices.'))).toBe(true);
  rt.undoControl(rt.ctl('Price')!);
  rt.undoRecord();
  await settle();
  await rt.goTo(rt.newRow);
  type(rt, 'Price', '2');
  await settle();
  rt.activeCtl = rt.ctl('Price')!;
  expect(await rt.goTo(0)).toBe(false);
  expect(dialogs.some(d => /must enter a value in the 'Name' field/.test(d))).toBe(true);
});

it('adds a record with BeforeInsert and AfterInsert, and deletes one', async () => {
  const rt = await open('Items', itemsForm(`Option Compare Database
Private Sub Form_BeforeDelConfirm(Cancel As Integer, Response As Integer)
  Response = 0
End Sub
`));
  await rt.goTo(rt.newRow);
  const n = rt.trace.length;
  type(rt, 'ItemName', 'Elderberry');
  await settle();
  rt.activeCtl = rt.ctl('ItemName')!;
  expect(await rt.saveRecord()).toBe(true);
  expect(events(rt, n)).toEqual(['Form_BeforeInsert', 'Form_Dirty', 'ItemName_Change', 'ItemName_BeforeUpdate', 'ItemName_AfterUpdate', 'Form_BeforeUpdate', 'Form_AfterUpdate', 'Form_AfterInsert']);
  expect((await vdb.query("SELECT Qty FROM Items WHERE Name = 'Elderberry'")).rows[0][0]).toBe(5);
  await rt.goTo(0);
  const m = rt.trace.length;
  expect(await rt.deleteRecord()).toBe(true);
  expect(events(rt, m)).toEqual(['Form_Delete', 'Form_BeforeDelConfirm', 'Form_AfterDelConfirm', 'Form_Current']);
  expect((await vdb.query("SELECT count(*) FROM Items WHERE Name = 'Apple'")).rows[0][0]).toBe(0);
  expect(text(rt, 'ItemName')).toBe('Banana');
});

it('AllowEdits = False makes bound controls read-only; DataEntry opens on a new record', async () => {
  let rt = await open('Items', itemsForm('', [], { AllowEdits: false }));
  type(rt, 'ItemName', 'Changed');
  await settle();
  expect(rt.dirty).toBe(false);
  expect(text(rt, 'ItemName')).toBe('Apple');
  await rt.close(true);
  await until(() => ws.mode === 'design', 'the program to end');
  rt = await open('Items2', itemsForm('', [], { DataEntry: true }));
  expect(rt.isNewRecord).toBe(true);
});

it('calculated controls follow the record and other controls; footer aggregates come from SQL', async () => {
  const f = itemsForm('', [
    ctl('TextBox', 'Total', { ControlSource: '=[Price]*[Qty]', Format: 'Currency' }),
    ctl('TextBox', 'Label2', { ControlSource: '=IIf([Qty]>5,"plenty","few") & " of " & [ItemName]' }),
    ctl('TextBox', 'SumValue', { ControlSource: '=Sum([Price]*[Qty])' }, { section: 'formFooter' }),
    ctl('TextBox', 'Bad', { ControlSource: '=[Price] +* 2' }),
  ]);
  section(f, 'formFooter').enabled = section(f, 'formHeader').enabled = true;
  const rt = await open('Items', f);
  await settle();
  expect(text(rt, 'Total')).toBe('$15.00');
  expect(text(rt, 'Label2')).toBe('plenty of Apple');
  expect(text(rt, 'SumValue')).toBe(String(1.5 * 10 + 0.5 * 20 + 3 * 4 + 6 * 2));
  expect(text(rt, 'Bad')).toBe('#Name?');
  type(rt, 'Qty', '2');
  await settle();
  rt.activeCtl = rt.ctl('Qty')!;
  await rt.saveRecord();
  await settle();
  expect(text(rt, 'Total')).toBe('$3.00');
  expect(text(rt, 'Label2')).toBe('few of Apple');
  expect(text(rt, 'SumValue')).toBe(String(1.5 * 2 + 0.5 * 20 + 3 * 4 + 6 * 2));
});

it('a combo box stores its bound column and shows the first visible one', async () => {
  const rt = await open('Items', itemsForm(`Option Compare Database
Private Sub cmd_Click()
  Debug.Print Me!Cat.Value; "|"; Me!Cat.Column(1); "|"; Me!Cat.ListCount
End Sub
`, [
    ctl('ComboBox', 'Cat', { ControlSource: 'CatID', RowSource: 'SELECT CatID, CatName FROM Categories ORDER BY CatName', ColumnCount: 2, ColumnWidths: '0;1440', BoundColumn: 1, LimitToList: true }),
    ctl('CommandButton', 'cmd', { Caption: 'Go' }),
  ]));
  expect(text(rt, 'Cat')).toBe('Snacks');
  rt.ctl('cmd')!.view!.el.click();
  await until(() => out !== '', 'Debug.Print');
  expect(out.trim()).toBe('2 |Snacks| 2');
  type(rt, 'Cat', 'Tea');
  await settle();
  rt.activeCtl = rt.ctl('Cat')!;
  expect(await rt.saveRecord()).toBe(true);
  expect((await vdb.query('SELECT CatID FROM Items WHERE ID = 1')).rows[0][0]).toBe(1);
  type(rt, 'Cat', 'Coffee');
  await settle();
  expect(await rt.saveRecord()).toBe(false);
  expect(dialogs.some(d => d.includes("isn't an item in the list"))).toBe(true);
});

it('a subform shows the records linked to the main record and fills the link field of new ones', async () => {
  const sub = itemsForm('', [], { DefaultView: 'continuous', Caption: 'Sub' });
  sub.controls = [ctl('TextBox', 'ItemName', { ControlSource: 'Name' }), ctl('TextBox', 'CatID', { ControlSource: 'CatID' })];
  await vdb.saveObject('form', 'ItemsSub', serializeForm(sub));
  const main = newForm();
  Object.assign(main.props, { RecordSource: 'Categories', Caption: 'Cats' });
  main.controls = [
    ctl('TextBox', 'CatName', { ControlSource: 'CatName' }),
    ctl('Subform', 'Child', { SourceObject: 'Form.ItemsSub', LinkMasterFields: 'CatID', LinkChildFields: 'CatID' }, { height: 3000 }),
    ctl('CommandButton', 'cmd', { Caption: 'Go' }),
  ];
  main.code = `Option Compare Database
Private Sub cmd_Click()
  Debug.Print Me!Child.Form!ItemName; "|"; Me!Child.Form.Parent!CatName
End Sub
`;
  const rt = await open('Cats', main);
  const child = rt.subform(rt.ctl('Child')!)!;
  await until(() => child.trace.includes('Form_Current'), 'the subform');
  expect(child.data!.count).toBe(2);   // Tea: Cherry, Darjeeling
  expect(text(child, 'ItemName')).toBe('Cherry');
  rt.ctl('cmd')!.view!.el.click();
  await until(() => out !== '' || dialogs.length > 0, 'Debug.Print');
  expect(dialogs).toEqual([]);
  expect(out.trim()).toBe('Cherry|Tea');
  await rt.goTo(1);
  await settle();
  await until(() => child.data!.count === 2 && text(child, 'ItemName') === 'Apple', 'the subform to follow');
  await child.goTo(child.newRow);
  type(child, 'ItemName', 'Pretzel');
  await settle();
  child.activeCtl = child.ctl('ItemName')!;
  expect(await child.saveRecord()).toBe(true);
  expect((await vdb.query("SELECT CatID FROM Items WHERE Name = 'Pretzel'")).rows[0][0]).toBe(2);
});

it('Me: fields, Dirty, NewRecord, RecordsetClone with Bookmark, Filter and Requery', async () => {
  const rt = await open('Items', itemsForm(`Option Compare Database
Private Sub cmd_Click()
  Dim rs As Object
  Debug.Print Me!ItemName; "|"; Me.ItemName.Value; "|"; Me!CatID; "|"; Me.NewRecord; "|"; Me.Dirty
  Me!ItemName = "Avocado"
  Debug.Print Me.Dirty
  Me.Dirty = False
  Debug.Print Me.Dirty
  Set rs = Me.RecordsetClone
  rs.FindFirst "Name = 'Cherry'"
  Me.Bookmark = rs.Bookmark
  Debug.Print Me!ItemName
  Me.Filter = "Price > 2"
  Me.FilterOn = True
  Debug.Print Me.RecordsetClone.RecordCount; "|"; Me!ItemName
  Me.FilterOn = False
  Me.Requery
  Debug.Print Me.RecordsetClone.RecordCount
  Me.Caption = "Changed"
  ItemName.Visible = False
End Sub
`, [ctl('CommandButton', 'cmd', { Caption: 'Go' })]));
  rt.ctl('cmd')!.view!.el.click();
  await until(() => out.split('\n').length >= 7, 'the output');
  expect(out.split('\n').slice(0, 6)).toEqual(['Apple|Apple| 2 |False|False', 'True', 'False', 'Cherry', ' 2 |Cherry', ' 4 ']);
  expect((await vdb.query('SELECT Name FROM Items WHERE ID = 1')).rows[0][0]).toBe('Avocado');
  await until(() => rt.caption === 'Changed', 'the caption');
  expect(rt.ctl('ItemName')!.view!.el.style.display).toBe('none');
});

it('control events: Enter, GotFocus, Exit, LostFocus when the focus moves', async () => {
  const rt = await open('Items', itemsForm());
  const a = rt.ctl('ItemName')!.view!.inputEl!, b = rt.ctl('Price')!.view!.inputEl!;
  a.focus();
  await settle();
  const n = rt.trace.length;
  type(rt, 'ItemName', 'Apple pie');
  b.focus();
  await settle();
  expect(events(rt, n)).toEqual(['Form_Dirty', 'ItemName_Change', 'ItemName_BeforeUpdate', 'ItemName_AfterUpdate', 'ItemName_Exit', 'ItemName_LostFocus', 'Price_Enter', 'Price_GotFocus']);
});

it('closing saves the record and fires Unload, Deactivate, Close; Unload can cancel', async () => {
  const rt = await open('Items', itemsForm(`Option Compare Database
Public Stay As Boolean
Private Sub Form_Unload(Cancel As Integer)
  Cancel = Stay
End Sub
`));
  type(rt, 'ItemName', 'Closing');
  await settle();
  const n = rt.trace.length;
  await ws.currentSession!.immediate('Form_Items.Stay = True');
  expect(await rt.close(false)).toBe(false);
  expect(rt.isClosed).toBe(false);
  await ws.currentSession!.immediate('Form_Items.Stay = False');
  expect(await rt.close(false)).toBe(true);
  expect(events(rt, n).filter(e => e.startsWith('Form_'))).toEqual(['Form_BeforeUpdate', 'Form_AfterUpdate', 'Form_Unload', 'Form_Unload', 'Form_Deactivate', 'Form_Close']);
  expect((await vdb.query('SELECT Name FROM Items WHERE ID = 1')).rows[0][0]).toBe('Closing');
  await until(() => ws.mode === 'design', 'the program to end');
});

it('a run-time error in form code shows the error dialog; End closes the forms', async () => {
  answer = 'End';
  const rt = await open('Items', itemsForm(`Option Compare Database
Private Sub cmd_Click()
  Dim x As Integer
  x = 1 / 0
End Sub
`, [ctl('CommandButton', 'cmd', { Caption: 'Go' })]));
  rt.ctl('cmd')!.view!.el.click();
  await until(() => ws.mode === 'design', 'the program to end');
  expect(dialogs.some(d => /Division by zero/i.test(d))).toBe(true);
  expect(rt.isClosed || !document.contains(rt.win!.el)).toBe(true);
});

it('a breakpoint in the form module (open in a code window) stops the click in break mode', async () => {
  const code = `Option Compare Database
Private Sub cmd_Click()
  Debug.Print "a"
  Debug.Print "b"
End Sub
`;
  const def = itemsForm(code, [ctl('CommandButton', 'cmd', { Caption: 'Go' })]);
  await vdb.saveObject('form', 'Items', serializeForm(def));
  await ws.load(vdb);
  await ws.openFormModule('Items', code);
  const m = ws.modules.find(x => x.name === 'Form_Items')!;
  const cw = getCodeWindow(ws.ide, m.id)!;
  expect(cw.toggleBreakpoint(4)).toBe(true);
  await ws.openForm('Items');
  await until(() => ws.openForms.length > 0 && ws.openForms[0].trace.includes('Form_Current'), 'the form to open');
  ws.openForms[0].ctl('cmd')!.view!.el.click();
  await until(() => ws.mode === 'break', 'break mode');
  expect(out).toBe('a\n');
  ws.stop();
  await until(() => ws.mode === 'design', 'the end');
});

it('a continuous form shows each row\'s own calculated value, including the current row after moving', async () => {
  const f = itemsForm('', [ctl('TextBox', 'Total', { ControlSource: '=[Price]*[Qty]', Format: 'Currency' })], { DefaultView: 'continuous' });
  const rt = await open('Items', f);
  await settle();
  for (const row of [2, 0, 3, 1]) {
    await rt.goTo(row);
    await settle();
    const want = [15, 10, 12, 12][row];
    expect(text(rt, 'Total'), `row ${row}`).toBe(`$${want}.00`);
  }
});

it('clicking the record selector selects the record and the Delete key deletes it after the confirmation', async () => {
  const rt = await open('Items', itemsForm('', [], { DefaultView: 'continuous' }));
  await settle();
  await rt.goTo(1);
  await settle();
  const sel = (rt as unknown as { selectorEl: HTMLElement }).selectorEl;
  sel.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  await settle();
  expect(sel.classList.contains('vfr-picked')).toBe(true);
  (rt as unknown as { root: HTMLElement }).root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
  await until(() => dialogs.some(d => d.includes('delete 1 record')), 'the confirmation');
  await until(() => rt.data!.count === 3, 'the record to go');
  expect((await vdb.query("SELECT COUNT(*) FROM Items WHERE Name = 'Banana'")).rows[0][0]).toBe(0);
});
