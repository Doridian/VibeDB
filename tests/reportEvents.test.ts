// @vitest-environment jsdom
// Report events in the program (Open/NoData/Format/Print/Page/Close, Me!Ctl, Me.Section), DoCmd.OpenReport with a WHERE
// condition and OpenArgs, DoCmd.Close acReport, Reports!, CurrentProject.AllReports, DoCmd.OutputTo acOutputReport.
import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Backend } from '@vb/backend/backend';
import { vdbApiOver } from '../src/backend/vdbApi';
import { VdbFile } from '../src/db/vdbFile';
import { QueryStore } from '../src/query/queryStore';
import { SchemaStore } from '../src/schema/schemaStore';
import { newField } from '../src/schema/types';
import { VbaWorkspace } from '../src/vba/vbaWorkspace';
import { ReportShell } from '../src/reports/reportShell';
import { newReport, serializeReport, type ReportControl } from '../src/reports/reportModel';
import { NodeSqliteDb } from './support/nodeSqliteDb';

const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() {} };
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => rect as DOMRect;

let dir: string, vdb: VdbFile, ws: VbaWorkspace, reports: ReportShell, out: string, dialogs: string[], stopDialogs: boolean;
let files: Map<string, string>;

async function dialogPump(): Promise<void> {
  while (!stopDialogs) {
    for (const o of document.querySelectorAll('.dlg98-overlay')) {
      if ((o as HTMLElement).dataset.seen) continue;
      (o as HTMLElement).dataset.seen = '1';
      dialogs.push((o.textContent ?? '').replace(/\s+/g, ' ').trim());
      o.querySelector('button')?.click();
    }
    await new Promise(r => setTimeout(r, 2));
  }
}

let seq = 0;
const ctl = (type: ReportControl['type'], name: string, props: ReportControl['props'] = {}, section = 'detail'): ReportControl =>
  ({ id: `r${++seq}`, name, type, section, parentId: null, left: 100 + seq * 1500, top: 0, width: 1400, height: 255, props });

const CODE = `Option Compare Database

Private Sub Report_Open(Cancel As Integer)
    Debug.Print "open "; Me.OpenArgs
    If Me.OpenArgs = "cancel" Then Cancel = True
End Sub

Private Sub Report_NoData(Cancel As Integer)
    MsgBox "There are no items."
    Cancel = True
End Sub

Private Sub Detail_Format(Cancel As Integer, FormatCount As Integer)
    If Me!Price > 5 Then Cancel = True
    Me!Flag.Caption = IIf(Me!Qty > 5, "many", "few")
    Me!Hidden.Visible = (Me!Qty > 15)
End Sub

Private Sub ReportFooter_Format(Cancel As Integer, FormatCount As Integer)
    Me.Section(acDetail).Visible = True
End Sub

Private Sub Report_Page()
    Debug.Print "page "; Me.Page
End Sub

Private Sub Report_Close()
    Debug.Print "close"
End Sub
`;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-rep-'));
  document.body.innerHTML = '';
  vdb = await VdbFile.open(vdbApiOver(new NodeSqliteDb()), path.join(dir, 'Shop.vdb'));
  const schema = new SchemaStore(vdb);
  await schema.create({
    name: 'Items',
    fields: [
      { ...newField('ID', 'autonumber') }, { ...newField('Name', 'text'), size: 40 }, { ...newField('Price', 'currency') },
      { ...newField('Qty', 'number'), numberSize: 'long' }, { ...newField('CatID', 'number'), numberSize: 'long' },
    ],
    indexes: [{ name: 'PrimaryKey', primary: true, fields: [{ name: 'ID' }] }],
  });
  await vdb.execute(`INSERT INTO Items (Name, Price, Qty, CatID) VALUES ('Apple', 1.5, 10, 2), ('Banana', 0.5, 20, 2), ('Cherry', 3, 4, 1), ('Darjeeling', 6, 2, 1)`);
  const r = newReport();
  r.props.RecordSource = 'Items';
  r.props.OrderBy = 'Name';
  r.props.OrderByOn = true;
  r.controls = [ctl('TextBox', 'ItemName', { ControlSource: 'Name' }), ctl('Label', 'Flag', { Caption: '?' }), ctl('Label', 'Hidden', { Caption: 'LOTS' })];
  r.code = CODE;
  r.props.HasModule = true;
  await vdb.saveObject('report', 'Item List', serializeReport(r));
  const plain = newReport();
  plain.props.RecordSource = 'Items';
  plain.controls = [ctl('TextBox', 'ItemName', { ControlSource: 'Name' })];
  await vdb.saveObject('report', 'Plain', serializeReport(plain));
  await vdb.saveObject('module', 'Module1', `Option Compare Database
Sub OpenIt()
    DoCmd.OpenReport "Item List", acViewPreview, , "CatID = 1", , "hi"
    Debug.Print "count "; Reports.Count; " "; Reports![Item List].Name; " "; Reports(0).OpenArgs
    Debug.Print "loaded "; CurrentProject.AllReports("Item List").IsLoaded; " "; CurrentProject.AllReports("Plain").IsLoaded
End Sub

Sub OpenCancelled()
    On Error Resume Next
    DoCmd.OpenReport "Item List", acViewPreview, , , , "cancel"
    Debug.Print "err1 "; Err.Number
    Err.Clear
    DoCmd.OpenReport "Item List", acViewPreview, , "CatID = 99"
    Debug.Print "err2 "; Err.Number
End Sub
`);
  out = '';
  dialogs = [];
  files = new Map();
  stopDialogs = false;
  void dialogPump();
  const mdi = document.body.appendChild(document.createElement('div'));
  const backend = new NodeSqliteDb() as unknown as Backend;
  ws = new VbaWorkspace({
    mdiHost: mdi, backend,
    immediate: () => ({ print: (t, nl) => { out += nl ? `${t}\n` : t; }, show() {}, focus() {} }),
    onError: e => { dialogs.push(`error: ${String(e)}`); },
    shell: {
      openTable: async () => {}, showResults: async () => {}, askParameter: async () => null, quit: () => {},
      openReport: (name, view, o) => reports.openReport(name, view, o.where, o),
      closeReport: async name => reports.closeReport(name),
      openReports: () => reports.openReports(),
      outputReport: (name, p) => reports.outputPdf(name, p),
    },
  });
  reports = new ReportShell({
    mdiHost: mdi, backend: { ...backend, writeTextFile: async (p: string, t: string) => { files.set(p, t); } } as unknown as Backend,
    vdb: () => vdb, schema: () => schema, queries: () => new QueryStore(vdb, schema), offset: () => 0, reportsChanged: () => {},
    showError: e => { dialogs.push(`error: ${String(e)}`); },
    withCode: (rep, body) => ws.withReport(rep, body),
  });
  await ws.load(vdb);
});
afterEach(async () => {
  reports.closeAll();
  await ws.unload();
  stopDialogs = true;
  await vdb.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const previewText = () => [...document.querySelectorAll('.rp-window, .mdi-window')].map(e => e.textContent ?? '').join(' ');

it('DoCmd.OpenReport with a WHERE condition and OpenArgs runs Open, Format (cancel, captions, Visible), Page; Reports! and AllReports', async () => {
  await ws.immediateLine('OpenIt');
  expect(dialogs).toEqual([]);
  expect(out).toContain('open hi');
  expect(out).toMatch(/page +1/);
  expect(out).toMatch(/count +1 +Item List hi/);
  expect(out).toContain('loaded True False');
  const text = previewText();
  expect(text).toContain('Cherry');
  expect(text).toContain('few');
  expect(text).not.toContain('Darjeeling');   // Format cancelled it
  expect(text).not.toContain('Apple');        // the WHERE condition
  expect(text).not.toContain('LOTS');
  expect(ws.running).toBe(true);               // the report keeps the program
  await ws.immediateLine('DoCmd.Close acReport, "Item List"');
  expect(out).toContain('close');
  expect(reports.openReports()).toHaveLength(0);
});

it('from the Database Window: a program starts for the report and ends when it closes', async () => {
  expect(await reports.openReport('Item List')).toBe(true);
  expect(ws.running).toBe(true);
  const text = previewText();
  expect(text).toContain('Banana');
  expect(text).toContain('many');
  expect(text).toContain('LOTS');   // Banana's Qty 20
  reports.closeAll();
  for (let i = 0; i < 200 && ws.running; i++) await new Promise(r => setTimeout(r, 2));
  expect(out).toContain('close');
  expect(ws.running).toBe(false);
});

it('Open and NoData cancel: DoCmd.OpenReport raises 2501, the code shows its own message', async () => {
  await ws.immediateLine('OpenCancelled');
  expect(out).toMatch(/err1 +2501/);
  expect(out).toMatch(/err2 +2501/);
  expect(dialogs.some(d => d.includes('There are no items.'))).toBe(true);
  expect(reports.openReports()).toHaveLength(0);
});

it('a report without a module opens without a program; OutputTo writes a PDF', async () => {
  expect(await reports.openReport('Plain')).toBe(true);
  expect(ws.running).toBe(false);
  expect(reports.openReports().map(r => r.name)).toEqual(['Plain']);
  reports.closeAll();
  // the Switchboard Manager's "Open Report" items
  await ws.immediateLine('DoCmd.OpenReport "Plain", acViewPreview');
  expect(reports.openReports().map(r => r.name)).toEqual(['Plain']);
  reports.closeAll();
  await ws.immediateLine('DoCmd.OutputTo acOutputReport, "Item List", acFormatPDF, "/tmp/out.pdf"');
  const pdf = files.get('/tmp/out.pdf')!;
  expect(pdf.startsWith('%PDF')).toBe(true);
  const hex = (t: string) => Buffer.from(t, 'latin1').toString('hex');
  expect(pdf.toLowerCase()).toContain(hex('Cherry'));
  expect(pdf.toLowerCase()).not.toContain(hex('Darjeeling'));
});
