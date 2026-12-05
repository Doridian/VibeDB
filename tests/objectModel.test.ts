// @vitest-environment jsdom
// The VBA object model (phase 7): Jet SQL from programs (CurrentDb.Execute / OpenRecordset, DoCmd.RunSQL), DAO collections
// (TableDefs, QueryDefs with parameters, Relations), domain aggregates, DoCmd, Forms!, Screen, CurrentProject, acDialog,
// SetWarnings, and modules usable from forms, calculated controls and the Immediate window.
import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Backend } from '@vb/backend/backend';
import { vdbApiOver } from '../src/backend/vdbApi';
import { VdbFile } from '../src/db/vdbFile';
import { newForm, serializeForm, type FormControl, type FormDef } from '../src/forms/formModel';
import { QueryStore } from '../src/query/queryStore';
import { RelationshipStore } from '../src/schema/relationships';
import { SchemaStore } from '../src/schema/schemaStore';
import { newField } from '../src/schema/types';
import { VbaWorkspace } from '../src/vba/vbaWorkspace';
import { NodeSqliteDb } from './support/nodeSqliteDb';

const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() {} };
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => rect as DOMRect;

const tick = () => new Promise(r => setTimeout(r, 0));
async function until(cond: () => boolean, what = 'condition'): Promise<void> {
  for (let i = 0; i < 3000 && !cond(); i++) await tick();
  if (!cond()) throw new Error(`timed out waiting for ${what}`);
}

let dir: string, vdb: VdbFile, ws: VbaWorkspace, out: string, dialogs: string[], answer: string, stopDialogs: boolean;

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

let seq = 0;
function ctl(type: FormControl['type'], name: string, props: FormControl['props'] = {}): FormControl {
  return { id: `k${++seq}`, name, type, section: 'detail', parentId: null, left: 1200, top: 100 + seq * 300, width: 1800, height: 255, props };
}
function form(recordSource: string, controls: FormControl[], code = ''): FormDef {
  const f = newForm();
  Object.assign(f.props, { RecordSource: recordSource, Caption: recordSource || 'Dialog' });
  f.controls = controls;
  f.code = code;
  return f;
}

const MODULE = `Option Compare Database
Option Explicit

Public Function Doubled(x As Variant) As Variant
    Doubled = Nz(x, 0) * 2
End Function

Sub ShowDialog()
    DoCmd.OpenForm "Dlg", , , , , acDialog, "hello"
    Debug.Print "after "; Forms!Dlg!Answer
    DoCmd.Close acForm, "Dlg"
End Sub
`;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-om-'));
  document.body.innerHTML = '';
  vdb = await VdbFile.open(vdbApiOver(new NodeSqliteDb()), path.join(dir, 'Shop.vdb'));
  const schema = new SchemaStore(vdb);
  await schema.create({
    name: 'Categories', fields: [{ ...newField('CatID', 'autonumber') }, { ...newField('CatName', 'text'), size: 30 }],
    indexes: [{ name: 'PrimaryKey', primary: true, fields: [{ name: 'CatID' }] }],
  });
  await schema.create({
    name: 'Items',
    fields: [
      { ...newField('ID', 'autonumber') },
      { ...newField('Name', 'text'), size: 40, required: true },
      { ...newField('Price', 'currency') },
      { ...newField('Qty', 'number'), numberSize: 'long' },
      { ...newField('CatID', 'number'), numberSize: 'long' },
      { ...newField('Added', 'datetime') },
    ],
    indexes: [{ name: 'PrimaryKey', primary: true, fields: [{ name: 'ID' }] }],
  });
  await vdb.execute("INSERT INTO Categories (CatName) VALUES ('Tea'), ('Snacks')");
  await vdb.execute(`INSERT INTO Items (Name, Price, Qty, CatID, Added) VALUES
    ('Apple', 1.5, 10, 2, '2026-01-05'), ('Banana', 0.5, 20, 2, '2026-02-10'), ('Cherry', 3, 4, 1, '2026-03-15'), ('Darjeeling', 6, 2, 1, '2026-04-20')`);
  await new RelationshipStore(vdb, schema).save({
    name: 'CategoriesItems', table: 'Categories', foreignTable: 'Items', fields: [{ field: 'CatID', foreignField: 'CatID' }],
    enforce: true, cascadeUpdate: false, cascadeDelete: false, joinType: 1,
  });
  const queries = new QueryStore(vdb, schema);
  await queries.save({ name: 'Cheap Items', sql: 'SELECT Name, Price FROM Items WHERE Price < 2 ORDER BY Name' });
  await queries.save({ name: 'Items In', sql: 'SELECT Name FROM Items WHERE CatID = [Which Category] ORDER BY Name' });
  await queries.save({ name: 'Raise Prices', sql: 'UPDATE Items SET Price = Price + 1 WHERE CatID = 1' });
  await vdb.saveObject('module', 'Module1', MODULE);
  await vdb.saveObject('form', 'Items', serializeForm(form('Items', [
    ctl('TextBox', 'ID', { ControlSource: 'ID' }),
    ctl('TextBox', 'ItemName', { ControlSource: 'Name' }),
    ctl('TextBox', 'Qty', { ControlSource: 'Qty' }),
    ctl('TextBox', 'Twice', { ControlSource: '=Doubled([Qty])' }),
    ctl('TextBox', 'CatName', { ControlSource: '=DLookup("CatName","Categories","CatID=" & [CatID])' }),
    ctl('TextBox', 'Args', { ControlSource: '=Nz([OpenArgs], "-")' }),
  ])));
  await vdb.saveObject('form', 'Dlg', serializeForm(form('', [
    ctl('TextBox', 'Answer'),
    ctl('CommandButton', 'OK', { Caption: 'OK' }),
  ], `Option Compare Database

Private Sub Form_Load()
    Me!Answer = Me.OpenArgs
End Sub

Private Sub OK_Click()
    Me.Visible = False
End Sub
`)));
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
  await ws.load(vdb);
});
afterEach(async () => {
  await ws.unload();
  stopDialogs = true;
  await vdb.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Runs Immediate window lines (each starts a program unless forms keep one running) and returns their results. */
async function imm(...lines: string[]): Promise<string[]> {
  const r: string[] = [];
  for (const l of lines) r.push((await ws.immediateLine(l)).trim());
  return r;
}
const q = async (sql: string) => (await vdb.query(sql)).rows;

it('Execute translates Jet SQL (Like *, #dates#, IIf, "strings") and reports RecordsAffected; select is error 3065', async () => {
  // each line is a program of its own: RecordsAffected is read in the same line
  expect(await imm(
    'CurrentDb.Execute "UPDATE Items SET Qty = IIf(Qty > 5, Qty + 1, Qty) WHERE Name Like \'?a*\' OR Added >= #3/1/2026#", dbFailOnError: Debug.Print CurrentDb.RecordsAffected',
    'CurrentDb.Execute "Raise Prices": Debug.Print CurrentDb.RecordsAffected',
    'CurrentDb.Execute "SELECT * FROM Items"',
  )).toEqual(['', '', expect.stringMatching(/3065|select query/i)]);
  expect(out).toBe(' 3 \n 2 \n');
  expect(await q('SELECT Name, Qty, Price FROM Items ORDER BY ID')).toEqual([['Apple', 10, 1.5], ['Banana', 21, 0.5], ['Cherry', 4, 4], ['Darjeeling', 2, 7]]);
});

it('OpenRecordset reads a table, a saved query and Jet SQL; a table recordset can be edited', async () => {
  expect(await imm(
    '? CurrentDb.OpenRecordset("Cheap Items").RecordCount',
    '? CurrentDb.OpenRecordset("SELECT Name FROM Items WHERE Added < #2/15/2026# AND Name Like ""B*""")!Name',
    '? CurrentDb.OpenRecordset("SELECT Count(*) AS N FROM [Cheap Items]")!N',
    '? CurrentDb.OpenRecordset("Items In").RecordCount',
  )).toEqual(['2', 'Banana', '2', expect.stringMatching(/3061|Too few parameters/)]);
  await imm('Set rs = CurrentDb.OpenRecordset("Items", dbOpenDynaset): rs.FindFirst "Name = \'Cherry\'": rs.Edit: rs!Qty = 99: rs.Update');
  expect(await q("SELECT Qty FROM Items WHERE Name = 'Cherry'")).toEqual([[99]]);
});

it('QueryDefs: CreateQueryDef, SQL get/set saves, Parameters, OpenRecordset, Execute, Delete', async () => {
  expect(await imm(
    '? CurrentDb.QueryDefs.Count',
    '? CurrentDb.QueryDefs("Items In").Parameters.Count & " " & CurrentDb.QueryDefs("Items In").Parameters(0).Name',
  )).toEqual(['3', '1 Which Category']);
  // a parameter query through its QueryDef
  await imm('Set qd = CurrentDb.QueryDefs("Items In"): qd.Parameters("Which Category") = 1: Set rs = qd.OpenRecordset(): Debug.Print rs.RecordCount; rs!Name');
  expect(out).toBe(' 2 Cherry\n');
  out = '';
  await imm('Set qd = CurrentDb.CreateQueryDef("Big", "SELECT Name FROM Items WHERE Qty > 5"): Debug.Print qd.OpenRecordset().RecordCount');
  expect(out).toBe(' 2 \n');
  const queries = new QueryStore(vdb, new SchemaStore(vdb));
  expect((await queries.get('Big'))?.sql).toBe('SELECT Name FROM Items WHERE Qty > 5');
  await imm('CurrentDb.QueryDefs("Big").SQL = "SELECT Name FROM Items WHERE Qty > 15"');
  expect((await queries.get('Big'))?.sql).toBe('SELECT Name FROM Items WHERE Qty > 15');
  expect(await imm('? CurrentDb.OpenRecordset("Big").RecordCount')).toEqual(['1']);
  // an action query with a parameter
  await imm('Set qd = CurrentDb.CreateQueryDef("", "UPDATE Items SET Qty = 0 WHERE Name = [Who]"): qd!Who = "Apple": qd.Execute dbFailOnError: Debug.Print qd.RecordsAffected');
  expect(out).toBe(' 2 \n 1 \n');
  expect(await q("SELECT Qty FROM Items WHERE Name = 'Apple'")).toEqual([[0]]);
  await imm('CurrentDb.QueryDefs.Delete "Big"');
  expect(await queries.get('Big')).toBeNull();
});

it('TableDefs with Fields (Name, Type, Size) and RecordCount; Relations; CurrentDb.Name', async () => {
  const [count, names, field, rc, rel, dbName] = await imm(
    '? CurrentDb.TableDefs.Count',
    's = "": For Each td In CurrentDb.TableDefs: s = s & td.Name & ",": Next: Debug.Print s',
    'Set f = CurrentDb.TableDefs("Items").Fields("Name"): Debug.Print f.Name; f.Type; f.Size; CurrentDb.TableDefs("Items").Fields.Count',
    '? CurrentDb.TableDefs("Items").RecordCount',
    'Set r = CurrentDb.Relations(0): Debug.Print r.Name; " "; r.Table; " "; r.ForeignTable; " "; r.Fields(0).Name; " "; r.Fields(0).ForeignName',
    '? CurrentDb.Name = CurrentProject.FullName',
  );
  expect([count, rc, dbName]).toEqual(['2', '4', 'True']);
  expect([names, field, rel]).toEqual(['', '', '']);
  expect(out).toBe('Categories,Items,\nName 10  40  6 \nCategoriesItems Categories Items CatID CatID\n');
});

it('domain aggregates with Jet criteria, and Nz', async () => {
  expect(await imm(
    '? DLookup("Name", "Items", "ID = 2")',
    '? DLookup("Name", "Items", "Name Like \'D*\'")',
    '? DCount("*", "Items", "CatID = 2")',
    '? DSum("Qty", "Items")',
    '? DAvg("Price", "Items", "CatID = 1")',
    '? DMin("Added", "Items")',
    '? DMax("Price", "Cheap Items")',
    '? DFirst("Name", "Items") & DLast("Name", "Items")',
    '? IsNull(DLookup("Name", "Items", "ID = 99"))',
    '? Nz(DLookup("Name", "Items", "ID = 99"), "none")',
    '? DLookup("Nope", "Items")',
  )).toEqual(['Banana', 'Darjeeling', '2', '36', '4.5', '1/5/2026', '1.5', 'AppleDarjeeling', 'True', 'none', expect.stringMatching(/2471/)]);
});

it('DoCmd.OpenForm with a where condition and OpenArgs; Forms!X!Y, Forms(i), Count, AllForms IsLoaded, Screen', async () => {
  await imm('DoCmd.OpenForm "Items", , , "Qty > 5", , , "args!"');
  await until(() => ws.openForms.length === 1 && ws.openForms[0].trace.includes('Form_Current'), 'the form');
  const rt = ws.openForms[0];
  await until(() => rt.ctl('CatName')!.value === 'Snacks', 'calculated controls');
  expect(rt.ctl('Twice')!.value).toBe(20);   // =Doubled([Qty]) from a standard module
  expect(rt.ctl('Args')!.value).toBe('args!');
  expect(await imm(
    '? Forms!Items!ItemName',
    '? Forms("Items").Qty & " " & Forms.Count & " " & Forms(0).Name',
    '? CurrentProject.AllForms("Items").IsLoaded & " " & CurrentProject.AllForms("Dlg").IsLoaded & " " & CurrentProject.AllForms.Count',
    '? Screen.ActiveForm.Name',
    '? SysCmd(acSysCmdGetObjectState, acForm, "Items")',
    '? Application.Forms("Items").Caption',
  )).toEqual(['Apple', '10 1 Items', 'True False 2', 'Items', '1', 'Items']);
  expect(rt.data?.count).toBe(2);   // the where condition
  await imm('DoCmd.Close acForm, "Items"');
  await until(() => ws.openForms.length === 0, 'the form to close');
  expect(await imm('? CurrentProject.AllForms("Items").IsLoaded')).toEqual(['False']);
});

it('DoCmd.GoToRecord, ApplyFilter / ShowAllRecords, Requery, FindRecord, RunCommand', async () => {
  await imm('DoCmd.OpenForm "Items"');
  await until(() => ws.openForms[0]?.trace.includes('Form_Current'), 'the form');
  const rt = ws.openForms[0];
  await imm('DoCmd.GoToRecord , , acNext');
  expect(rt.cur).toBe(1);
  await imm('DoCmd.GoToRecord acForm, "Items", acLast');
  expect(rt.cur).toBe(3);
  expect(await imm('DoCmd.GoToRecord , , acNext, 5')).toEqual([expect.stringMatching(/2105/)]);
  await imm('DoCmd.GoToRecord , , acFirst');
  expect(rt.cur).toBe(0);
  await imm('DoCmd.GoToRecord , , acNewRec');
  expect(rt.isNewRecord).toBe(true);
  await imm('Forms!Items!ItemName = "Elderflower": Forms!Items!CatID = 1', 'DoCmd.RunCommand acCmdSaveRecord');
  expect(await q("SELECT COUNT(*) FROM Items WHERE Name = 'Elderflower'")).toEqual([[1]]);
  await imm('DoCmd.ApplyFilter , "CatID = 1"');
  expect(rt.data?.count).toBe(3);
  expect(rt.props.FilterOn).toBe(true);
  await imm('DoCmd.ShowAllRecords');
  expect(rt.data?.count).toBe(5);
  await imm('DoCmd.FindRecord "cher", acStart, , , , acAll');
  expect(rt.fieldValue('Name')).toBe('Cherry');
  await vdb.execute("INSERT INTO Items (Name, CatID) VALUES ('Fig', 1)");
  await imm('DoCmd.Requery');
  expect(rt.data?.count).toBe(6);
  await imm('DoCmd.GoToRecord , , acLast', 'DoCmd.RunCommand acCmdDeleteRecord');
  expect(await q("SELECT COUNT(*) FROM Items WHERE Name = 'Fig'")).toEqual([[0]]);
  expect(dialogs.some(d => d.includes('delete 1 record'))).toBe(true);
  await imm('DoCmd.Close');
  await until(() => ws.openForms.length === 0, 'the form to close');
});

it('OpenForm acDialog: the code waits until the form is hidden, then reads it and closes it', async () => {
  const done = ws.immediateLine('ShowDialog');
  await until(() => ws.openForms.length === 1 && ws.openForms[0].trace.includes('Form_Current'), 'the dialog');
  const dlg = ws.openForms[0];
  expect(dlg.isDialog).toBe(true);
  expect(document.querySelector('.vfr-veil')).not.toBeNull();
  for (let i = 0; i < 30; i++) await tick();
  expect(out).toBe('');   // still waiting
  expect(dlg.ctl('Answer')!.value).toBe('hello');
  (dlg.ctl('OK')!.view!.el as HTMLElement).click();
  await done;
  await until(() => out.includes('after'), 'the code after OpenForm');
  expect(out).toBe('after hello\n');
  await until(() => ws.openForms.length === 0, 'the dialog to close');
  expect(document.querySelector('.vfr-veil')).toBeNull();
});

it('DoCmd.RunSQL asks before changing rows unless SetWarnings False; No cancels (2501)', async () => {
  answer = 'No';
  expect(await imm('DoCmd.RunSQL "DELETE FROM Items WHERE CatID = 2"')).toEqual([expect.stringMatching(/2501/)]);
  expect(dialogs.pop()).toMatch(/delete 2 rows/);
  expect(await q('SELECT COUNT(*) FROM Items')).toEqual([[4]]);
  answer = 'Yes';
  await imm('DoCmd.RunSQL "UPDATE Items SET Qty = 1 WHERE Name = \'Apple\'"');
  expect(dialogs.pop()).toMatch(/update 1 row/);
  const n = dialogs.length;
  await imm('DoCmd.SetWarnings False: DoCmd.RunSQL "DELETE FROM Items WHERE CatID = 2": DoCmd.SetWarnings True');
  expect(dialogs.length).toBe(n);
  expect(await q('SELECT COUNT(*) FROM Items')).toEqual([[2]]);
  // OpenQuery of an action query asks the same way
  await imm('DoCmd.OpenQuery "Raise Prices"');
  expect(dialogs.pop()).toMatch(/update 2 rows/);
  expect(await q('SELECT Price FROM Items ORDER BY ID')).toEqual([[4], [7]]);
});

it('a form module calls DoCmd, Forms! and a standard module; Run Sub runs in the forms\' program', async () => {
  const f = form('', [ctl('CommandButton', 'Go', { Caption: 'Go' }), ctl('TextBox', 'Result')], `Option Compare Database
Private Sub Go_Click()
    DoCmd.OpenForm "Items", , , "Name = 'Cherry'"
    Me!Result = Forms!Items!ItemName & " " & Doubled(Forms!Items!Qty) & " " & DCount("*", "Items")
    DoCmd.Close acForm, "Items"
End Sub
`);
  await vdb.saveObject('form', 'Menu', serializeForm(f));
  await ws.load(vdb);
  await ws.openForm('Menu');
  await until(() => ws.openForms[0]?.trace.includes('Form_Current'), 'the menu');
  const menu = ws.openForms[0];
  (menu.ctl('Go')!.view!.el as HTMLElement).click();
  await until(() => typeof menu.ctl('Result')!.value === 'string' && ws.openForms.length === 1, 'the click');
  expect(menu.ctl('Result')!.value).toBe('Cherry 8 4');
  // while the menu is open the Immediate window runs in the same program
  expect(await imm('? Forms.Count & Forms!Menu!Result')).toEqual(['1Cherry 8 4']);
});
