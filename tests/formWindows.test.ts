// @vitest-environment jsdom
// Form runtime, second pass: Tab Control pages, PopUp / Modal / BorderStyle and the other window properties,
// DoCmd.CancelEvent, SetWarnings and the delete confirmation.
import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Backend } from '@vb/backend/backend';
import { vdbApiOver } from '../src/backend/vdbApi';
import { VdbFile } from '../src/db/vdbFile';
import { newForm, serializeForm, type FormControl, type FormDef } from '../src/forms/formModel';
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

let dir: string, vdb: VdbFile, ws: VbaWorkspace, out: string, dialogs: string[], stopDialogs: boolean, mdi: HTMLElement;

async function dialogPump(): Promise<void> {
  while (!stopDialogs) {
    for (const o of document.querySelectorAll('.dlg98-overlay')) {
      if ((o as HTMLElement).dataset.seen) continue;
      (o as HTMLElement).dataset.seen = '1';
      dialogs.push((o.textContent ?? '').replace(/\s+/g, ' ').trim());
      [...o.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Yes')?.click();
    }
    await new Promise(r => setTimeout(r, 2));
  }
}

let seq = 0;
function ctl(type: FormControl['type'], name: string, props: FormControl['props'] = {}, extra: Partial<FormControl> = {}): FormControl {
  return { id: `k${++seq}`, name, type, section: 'detail', parentId: null, left: 1200, top: 100 + seq * 300, width: 1800, height: 255, props, ...extra };
}
function form(recordSource: string, controls: FormControl[], code = '', props: Partial<FormDef['props']> = {}): FormDef {
  const f = newForm();
  Object.assign(f.props, { RecordSource: recordSource, ...props });
  f.controls = controls;
  f.code = code;
  return f;
}
const save = (name: string, f: FormDef) => vdb.saveObject('form', name, serializeForm(f));

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-win-'));
  document.body.innerHTML = '';
  vdb = await VdbFile.open(vdbApiOver(new NodeSqliteDb()), path.join(dir, 'Shop.vdb'));
  await new SchemaStore(vdb).create({
    name: 'Items', fields: [{ ...newField('ID', 'autonumber') }, { ...newField('Name', 'text'), size: 40 }],
    indexes: [{ name: 'PrimaryKey', primary: true, fields: [{ name: 'ID' }] }],
  });
  await vdb.execute("INSERT INTO Items (Name) VALUES ('Apple'), ('Banana'), ('Cherry')");
  out = '';
  dialogs = [];
  stopDialogs = false;
  void dialogPump();
  mdi = document.body.appendChild(document.createElement('div'));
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

async function imm(...lines: string[]): Promise<string[]> {
  const r: string[] = [];
  for (const l of lines) r.push((await ws.immediateLine(l)).trim());
  return r;
}

// -- tab control ---------------------------------------------------------------------------------------------------

async function tabForm(): Promise<void> {
  const tab = ctl('TabControl', 'TabCtl', {}, { left: 100, top: 100, width: 4000, height: 2400 });
  const p1 = ctl('Page', 'PageOne', { Caption: 'General', PageIndex: 0 }, { parentId: tab.id });
  const p2 = ctl('Page', 'PageTwo', { Caption: 'More', PageIndex: 1 }, { parentId: tab.id });
  await save('Tabs', form('', [
    tab, p1, p2,
    ctl('TextBox', 'txtA', {}, { parentId: p1.id, left: 400, top: 700 }),
    ctl('TextBox', 'txtB', {}, { parentId: p2.id, left: 400, top: 700 }),
    ctl('TextBox', 'outside', {}, { left: 400, top: 2800 }),
  ], `Option Compare Database

Private Sub TabCtl_Change()
    Debug.Print "change "; Me!TabCtl.Value
End Sub
`));
}

const pageHost = (i: number) => mdi.querySelector<HTMLElement>(`.sst-page[data-tab="${i}"]`)!;

it('Tab Control: only the selected page shows; clicking a tab switches, sets Value and fires Change', async () => {
  await tabForm();
  await ws.openForm('Tabs');
  await until(() => ws.openForms.length === 1 && ws.openForms[0].trace.includes('Form_Current'), 'the form');
  const rt = ws.openForms[0];
  const tab = rt.ctl('TabCtl')!;
  expect(tab.value).toBe(0);
  expect([...mdi.querySelectorAll('.sst-tab')].map(t => t.textContent)).toEqual(['General', 'More']);
  expect(pageHost(0).style.display).toBe('');
  expect(pageHost(1).style.display).toBe('none');
  expect(pageHost(0).contains(rt.ctl('txtA')!.view!.el)).toBe(true);
  expect(pageHost(1).contains(rt.ctl('txtB')!.view!.el)).toBe(true);
  expect(rt.onHiddenPage(rt.ctl('txtB')!)).toBe(true);
  expect(rt.onHiddenPage(rt.ctl('txtA')!)).toBe(false);
  expect(rt.onHiddenPage(rt.ctl('outside')!)).toBe(false);
  // txtB is not focusable (not in the tab order) while its page is hidden
  await expect(rt.setFocusFromCode(rt.ctl('txtB')!)).rejects.toThrow(/2110/);

  mdi.querySelector('.sst-tab[data-index="1"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
  await until(() => rt.trace.includes('TabCtl_Change'), 'Change');
  expect(tab.value).toBe(1);
  expect(pageHost(0).style.display).toBe('none');
  expect(pageHost(1).style.display).toBe('');
  expect(rt.onHiddenPage(rt.ctl('txtB')!)).toBe(false);
  expect(rt.onHiddenPage(rt.ctl('txtA')!)).toBe(true);
  await rt.setFocusFromCode(rt.ctl('txtB')!);
  await until(() => out.includes('change'), 'the procedure');
  expect(out).toBe('change  1 \n');
});

it('Tab Control from code: Value get/set, Pages(i) and Pages("Name"), Count, Caption and Visible', async () => {
  await tabForm();
  await ws.openForm('Tabs');
  await until(() => ws.openForms.length === 1 && ws.openForms[0].trace.includes('Form_Current'), 'the form');
  const rt = ws.openForms[0];
  expect(await imm(
    '? Forms!Tabs!TabCtl.Value',
    '? Forms!Tabs!TabCtl.Pages.Count',
    '? Forms!Tabs!TabCtl.Pages(1).Caption & "/" & Forms!Tabs!TabCtl.Pages("PageOne").Caption & "/" & Forms!Tabs!TabCtl.Pages(1).Name',
    '? Forms!Tabs!TabCtl.Pages("PageTwo").PageIndex',
  )).toEqual(['0', '2', 'More/General/PageTwo', '1']);
  await imm('Forms!Tabs!TabCtl.Value = 1');
  expect(rt.ctl('TabCtl')!.value).toBe(1);
  expect(pageHost(1).style.display).toBe('');
  expect(out).toContain('change  1');
  expect((await imm('? Forms!Tabs!TabCtl'))[0]).toBe('1');
  await imm('Forms!Tabs!TabCtl.Pages(1).Caption = "Extra"');
  expect([...mdi.querySelectorAll('.sst-tab')].map(t => t.textContent)).toEqual(['General', 'Extra']);
  expect((await imm('Forms!Tabs!TabCtl.Value = 5'))[0]).toMatch(/2113|valid/);
  expect(rt.ctl('TabCtl')!.value).toBe(1);
  await imm('Forms!Tabs!TabCtl.Value = 0');
  expect(rt.ctl('TabCtl')!.value).toBe(0);
});

// -- pop-up, modal, border ----------------------------------------------------------------------------------------

it('Modal form: a veil blocks the other windows until it closes (the caller does not wait)', async () => {
  await save('Dlg', form('', [ctl('TextBox', 'Answer')], '', { Modal: true }));
  await save('Plain', form('Items', [ctl('TextBox', 'Name', { ControlSource: 'Name' })]));
  await ws.openForm('Plain');
  await until(() => ws.openForms.length === 1, 'Plain');
  await ws.openForm('Dlg');
  await until(() => ws.openForms.length === 2, 'Dlg');
  const dlg = ws.openForms[1];
  expect(dlg.isModal).toBe(true);
  expect(dlg.isDialog).toBe(false);
  expect(mdi.querySelector('.vfr-veil')).not.toBeNull();
  expect(dlg.win!.el.classList.contains('vfr-dialog')).toBe(true);
  expect((await imm('? Forms!Dlg.Modal & "/" & Forms!Dlg.PopUp'))[0]).toBe('True/True');
  await dlg.close(false);
  await until(() => !mdi.querySelector('.vfr-veil'), 'the veil to go');
  expect(ws.openForms.map(f => f.name)).toEqual(['Plain']);
});

it('PopUp form floats above the other windows; BorderStyle, ControlBox, buttons and AutoCenter shape the window', async () => {
  await save('Pop', form('', [ctl('TextBox', 'A')], '', { PopUp: true, BorderStyle: 'dialog', MinMaxButtons: false }));
  await save('Thin', form('', [ctl('TextBox', 'A')], '', { BorderStyle: 'thin', CloseButton: false }));
  await save('Bare', form('', [ctl('TextBox', 'A')], '', { BorderStyle: 'none' }));
  await save('NoBox', form('', [ctl('TextBox', 'A')], '', { ControlBox: false }));
  await save('Sizable', form('', [ctl('TextBox', 'A')]));
  for (const n of ['Pop', 'Thin', 'Bare', 'NoBox', 'Sizable']) { await ws.openForm(n); await until(() => ws.openForms.some(f => f.name === n), n); }
  const win = (n: string) => ws.openForms.find(f => f.name === n)!.win!.el;
  expect(win('Pop').classList.contains('vfr-popup')).toBe(true);
  expect(win('Pop').classList.contains('vfr-dialogborder')).toBe(true);
  expect(win('Pop').querySelector('.mdi98-grip')).toBeNull();
  expect(win('Pop').querySelector('.vfr-btn-max')).toBeNull();   // dialog border: close only
  expect(win('Sizable').classList.contains('vfr-popup')).toBe(false);
  expect(win('Sizable').querySelector('.mdi98-grip')).not.toBeNull();
  expect(win('Sizable').querySelector('.vfr-btn-max')).not.toBeNull();
  expect(win('Thin').querySelector('.mdi98-grip')).toBeNull();
  expect(win('Thin').querySelector('.vfr-btn-max')).not.toBeNull();
  expect(win('Thin').querySelector('.tb98-close')!.getAttribute('aria-disabled')).toBe('true');
  expect(win('Bare').classList.contains('vfr-noborder')).toBe(true);
  expect(win('NoBox').classList.contains('vfr-nocontrol')).toBe(true);
  // the maximize button works inside the MDI area and restores
  const max = win('Sizable').querySelector<HTMLElement>('.vfr-btn-max')!;
  const before = win('Sizable').style.width;
  max.click();
  expect(win('Sizable').classList.contains('vfr-max')).toBe(true);
  max.click();
  expect(win('Sizable').style.width).toBe(before);
  expect(win('Sizable').classList.contains('vfr-max')).toBe(false);
});

it('AutoCenter centers in the MDI area; AutoResize off gives the default window size', async () => {
  Object.defineProperty(mdi, 'clientWidth', { value: 1000 });
  Object.defineProperty(mdi, 'clientHeight', { value: 700 });
  await save('Mid', form('', [ctl('TextBox', 'A')], '', { AutoCenter: true }));
  await save('Big', form('', [ctl('TextBox', 'A')], '', { AutoResize: false }));
  await ws.openForm('Mid');
  await until(() => ws.openForms.some(f => f.name === 'Mid'), 'Mid');
  const w = ws.openForms[0].win!.el;
  expect(parseInt(w.style.left)).toBe(Math.round((1000 - parseInt(w.style.width)) / 2));
  expect(parseInt(w.style.top)).toBe(Math.round((700 - parseInt(w.style.height)) / 2));
  await ws.openForm('Big');
  await until(() => ws.openForms.some(f => f.name === 'Big'), 'Big');
  expect(parseInt(ws.openForms[1].win!.el.style.width)).toBeGreaterThanOrEqual(480);
});

// -- CancelEvent and SetWarnings ----------------------------------------------------------------------------------

it('DoCmd.CancelEvent cancels BeforeUpdate (the change stays unsaved) and Form_Open (the form does not open)', async () => {
  await save('Items', form('Items', [ctl('TextBox', 'Name', { ControlSource: 'Name' })], `Option Compare Database

Private Sub Form_BeforeUpdate(Cancel As Integer)
    If Me!Name = "Nope" Then DoCmd.CancelEvent
End Sub

Private Sub Form_Delete(Cancel As Integer)
    DoCmd.CancelEvent
End Sub
`));
  await save('Never', form('', [], `Option Compare Database

Private Sub Form_Open(Cancel As Integer)
    DoCmd.CancelEvent
End Sub
`));
  await ws.openForm('Items');
  await until(() => ws.openForms.length === 1 && ws.openForms[0].trace.includes('Form_Current'), 'Items');
  const rt = ws.openForms[0];
  await imm('Forms!Items!Name = "Nope"');
  expect(await rt.saveFromCode().then(() => 'saved', () => 'refused')).toBe('refused');
  expect((await vdb.query("SELECT COUNT(*) FROM Items WHERE Name = 'Nope'")).rows).toEqual([[0]]);
  await imm('Forms!Items!Name = "Yep"');
  await rt.saveFromCode();
  expect((await vdb.query("SELECT COUNT(*) FROM Items WHERE Name = 'Yep'")).rows).toEqual([[1]]);
  // Delete is cancelled too
  expect(await rt.deleteRecord()).toBe(false);
  expect((await vdb.query('SELECT COUNT(*) FROM Items')).rows).toEqual([[3]]);
  // outside a cancellable event: error 2046
  expect((await imm('DoCmd.CancelEvent'))[0]).toMatch(/2046|isn't available/);
  await imm('DoCmd.OpenForm "Never"');
  expect(ws.openForms.some(f => f.name === 'Never')).toBe(false);
});

it('SetWarnings False skips the form\'s own delete confirmation', async () => {
  await save('Items', form('Items', [ctl('TextBox', 'Name', { ControlSource: 'Name' })]));
  await ws.openForm('Items');
  await until(() => ws.openForms.length === 1 && ws.openForms[0].trace.includes('Form_Current'), 'Items');
  const rt = ws.openForms[0];
  expect(await rt.deleteRecord()).toBe(true);   // asks, the pump says Yes
  expect(dialogs.some(d => d.includes('delete 1 record'))).toBe(true);
  dialogs.length = 0;
  await imm('DoCmd.SetWarnings False');
  expect(await rt.deleteRecord()).toBe(true);
  expect(dialogs).toEqual([]);
  expect((await vdb.query('SELECT COUNT(*) FROM Items')).rows).toEqual([[1]]);
});
