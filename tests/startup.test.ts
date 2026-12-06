// @vitest-environment jsdom
// Phase 9: startup options (applied, bypassed with Shift), AutoExec, and the Switchboard Manager's generated form.
import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Backend } from '@vb/backend/backend';
import { vdbApiOver } from '../src/backend/vdbApi';
import { VdbFile } from '../src/db/vdbFile';
import { newForm, parseForm, serializeForm, type FormControl } from '../src/forms/formModel';
import { Shell } from '../src/shell/shell';
import { SchemaStore } from '../src/schema/schemaStore';
import { newField } from '../src/schema/types';
import { DEFAULT_STARTUP, isCustom, loadStartup, saveStartup } from '../src/startup/startupOptions';
import {
  Cmd, SWITCHBOARD_FORM, emptyModel, generateSwitchboardForm, loadSwitchboard, switchboardCode, writeSwitchboard, type SwModel,
} from '../src/startup/switchboard';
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

let dir: string, dbPath: string, vdb: VdbFile, out: string, dialogs: string[], stopDialogs: boolean;

async function dialogPump(): Promise<void> {
  while (!stopDialogs) {
    for (const o of document.querySelectorAll('.dlg98-overlay')) {
      if ((o as HTMLElement).dataset.seen) continue;
      (o as HTMLElement).dataset.seen = '1';
      dialogs.push((o.textContent ?? '').replace(/\s+/g, ' ').trim());
      [...o.querySelectorAll('button')].find(b => b.textContent?.trim() === 'OK')?.click();
    }
    await new Promise(r => setTimeout(r, 2));
  }
}

let seq = 0;
function ctl(type: FormControl['type'], name: string, props: FormControl['props'] = {}): FormControl {
  return { id: `k${++seq}`, name, type, section: 'detail', parentId: null, left: 1200, top: 100 + seq * 300, width: 1800, height: 255, props };
}
async function saveForm(name: string, code = '', controls: FormControl[] = [ctl('TextBox', 'A')], source = ''): Promise<void> {
  const f = newForm();
  f.controls = controls;
  f.props.RecordSource = source;
  f.code = code;
  await vdb.saveObject('form', name, serializeForm(f));
}

const AUTOEXEC = `Option Compare Database
Option Explicit

Public Function AutoExec()
    Debug.Print "autoexec forms="; Forms.Count
End Function
`;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-start-'));
  dbPath = path.join(dir, 'Shop.vdb');
  document.body.innerHTML = '';
  vdb = await VdbFile.open(vdbApiOver(new NodeSqliteDb()), dbPath);
  await new SchemaStore(vdb).create({
    name: 'Items', fields: [{ ...newField('ID', 'autonumber') }, { ...newField('Name', 'text'), size: 40 }],
    indexes: [{ name: 'PrimaryKey', primary: true, fields: [{ name: 'ID' }] }],
  });
  out = '';
  dialogs = [];
  stopDialogs = false;
  void dialogPump();
});
afterEach(async () => {
  stopDialogs = true;
  await vdb.close().catch(() => {});
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A Shell on the file (the workspace's Immediate window prints into `out`). */
function makeShell(): { shell: Shell; root: HTMLElement } {
  const root = document.body.appendChild(document.createElement('div'));
  const backend = new NodeSqliteDb() as unknown as Backend & { kind: string };
  Object.assign(backend, { kind: 'test', quitApp: async () => {}, showMainWindow: async () => {} });
  const shell = new Shell(root, backend, vdbApiOver(new NodeSqliteDb()));
  return { shell, root };
}

it('startup options round trip through vdb_meta; unreadable or missing values fall back to the defaults', async () => {
  expect(await loadStartup(vdb)).toEqual(DEFAULT_STARTUP);
  expect(isCustom(DEFAULT_STARTUP)).toBe(false);
  const o = { ...DEFAULT_STARTUP, appTitle: 'Shop', displayForm: 'Main', showStatusBar: false, allowFullMenus: false };
  await saveStartup(vdb, o);
  expect(await loadStartup(vdb)).toEqual(o);
  expect(isCustom(o)).toBe(true);
  await vdb.execute("UPDATE vdb_meta SET value = '{\"appTitle\": 5, \"showStatusBar\": false}' WHERE key = 'startup'");
  expect(await loadStartup(vdb)).toEqual({ ...DEFAULT_STARTUP, showStatusBar: false });
  await vdb.execute("UPDATE vdb_meta SET value = 'garbage' WHERE key = 'startup'");
  expect(await loadStartup(vdb)).toEqual(DEFAULT_STARTUP);
});

it('the shell applies the startup options on open: title, Display Form, hidden Database Window, status bar, menus, toolbar', async () => {
  await saveForm('Main');
  await saveStartup(vdb, {
    appTitle: 'Shop Floor', displayForm: 'Main', showDatabaseWindow: false, showStatusBar: false, allowFullMenus: false,
    allowBuiltInToolbars: false, allowShortcutMenus: false, allowSpecialKeys: true,
  });
  await vdb.close();
  const { shell, root } = makeShell();
  await shell.openPath(dbPath);
  await until(() => shell.workspace.openForms.length === 1, 'the Display Form');
  expect(shell.workspace.openForms[0].name).toBe('Main');
  expect(document.title).toBe('Shop Floor');
  expect(root.querySelector<HTMLElement>('.db98-window, .mdi98')?.style.display).toBeDefined();
  expect(shell.layout.statusHost.style.display).toBe('none');
  expect(shell.layout.toolbarHost.style.display).toBe('none');
  const tops = [...shell.layout.menubarHost.querySelectorAll<HTMLElement>('.mb98-top')];
  const hidden = tops.filter(t => t.style.display === 'none').map(t => t.textContent);
  expect(hidden).toEqual(expect.arrayContaining(['Insert', 'Tools']));
  expect(tops.filter(t => t.style.display !== 'none').map(t => t.textContent)).toEqual(expect.arrayContaining(['File', 'View', 'Window', 'Help']));
  // the Database Window is hidden; F11 brings it back (special keys allowed)
  const dbWin = [...shell.layout.mdiHost.querySelectorAll<HTMLElement>('.mdi98')].find(w => !w.querySelector('.vfr'))!;
  expect(dbWin.style.display).toBe('none');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F11', bubbles: true }));
  expect(dbWin.style.display).toBe('');
  // shortcut menus are suppressed
  const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
  shell.workspace.openForms[0].win!.body.dispatchEvent(ev);
  expect(ev.defaultPrevented).toBe(true);
  await shell.closeDatabase();
  expect(document.title).toBe('VibeDB');
  expect(shell.layout.statusHost.style.display).toBe('');
});

it('Special Keys off: F11 does not show a hidden Database Window', async () => {
  await saveForm('Main');
  await saveStartup(vdb, { ...DEFAULT_STARTUP, showDatabaseWindow: false, allowSpecialKeys: false });
  await vdb.close();
  const { shell } = makeShell();
  await shell.openPath(dbPath);
  const dbWin = [...shell.layout.mdiHost.querySelectorAll<HTMLElement>('.mdi98')][0];
  expect(dbWin.style.display).toBe('none');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F11', bubbles: true }));
  expect(dbWin.style.display).toBe('none');
  await shell.closeDatabase();
});

it('holding Shift (or bypassStartup) opens the database plain: nothing applied, no form, no AutoExec', async () => {
  await saveForm('Main');
  await vdb.saveObject('module', 'Startup', AUTOEXEC);
  await saveStartup(vdb, { ...DEFAULT_STARTUP, appTitle: 'Shop Floor', displayForm: 'Main', showStatusBar: false, allowFullMenus: false });
  await vdb.close();
  const { shell } = makeShell();
  await shell.openPath(dbPath, { bypassStartup: true });
  await tick();
  expect(shell.workspace.openForms.length).toBe(0);
  expect(document.title).toBe('VibeDB - Shop');
  expect(shell.layout.statusHost.style.display).toBe('');
  expect([...shell.layout.menubarHost.querySelectorAll<HTMLElement>('.mb98-top')].every(t => t.style.display === '')).toBe(true);
  // the options are still stored: Shift on the open itself
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true, bubbles: true }));
  await shell.openPath(dbPath);
  expect(shell.workspace.openForms.length).toBe(0);
  expect(document.title).toBe('VibeDB - Shop');
  window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', shiftKey: false, bubbles: true }));
  await shell.openPath(dbPath);
  await until(() => shell.workspace.openForms.length === 1, 'the Display Form once Shift is released');
  expect(document.title).toBe('Shop Floor');
  expect(shell.layout.statusHost.style.display).toBe('none');
  await shell.closeDatabase();
});

// -- AutoExec ---------------------------------------------------------------------------------------------------------

function workspace(): VbaWorkspace {
  const mdi = document.body.appendChild(document.createElement('div'));
  return new VbaWorkspace({
    mdiHost: mdi, backend: new NodeSqliteDb() as unknown as Backend,
    immediate: () => ({ print: (t, nl) => { out += nl ? `${t}\n` : t; }, show() {}, focus() {} }),
    onError: e => { dialogs.push(`error: ${String(e)}`); },
    shell: { openTable: async () => {}, showResults: async () => {}, askParameter: async () => null, quit: () => { out += '<quit>'; }, showDatabaseWindow: () => { out += '<dbwindow>'; } },
  });
}

it('AutoExec (a Public Function) runs after the startup form opened; a Sub works too; Private does not', async () => {
  await saveForm('Main');
  await vdb.saveObject('module', 'Startup', AUTOEXEC);
  const ws = workspace();
  await ws.load(vdb);
  expect(ws.hasAutoExec()).toBe(true);
  await ws.runStartup('Main');
  await until(() => out.includes('autoexec'), 'AutoExec');
  expect(out).toBe('autoexec forms= 1 \n');
  expect(ws.openForms.map(f => f.name)).toEqual(['Main']);
  await ws.unload();

  out = '';
  await vdb.saveObject('module', 'Startup', 'Sub AutoExec()\n    Debug.Print "sub ran"\nEnd Sub\n');
  const ws2 = workspace();
  await ws2.load(vdb);
  await ws2.runStartup(null);   // no form: the program only runs AutoExec and ends
  await until(() => out.includes('sub ran'), 'the Sub');
  expect(ws2.openForms.length).toBe(0);
  await ws2.unload();

  out = '';
  await vdb.saveObject('module', 'Startup', 'Private Sub AutoExec()\n    Debug.Print "no"\nEnd Sub\n');
  const ws3 = workspace();
  await ws3.load(vdb);
  expect(ws3.hasAutoExec()).toBe(false);
  await ws3.runStartup(null);
  expect(out).toBe('');
  await ws3.unload();
});

// -- Switchboard ------------------------------------------------------------------------------------------------------

const MODEL: SwModel = {
  pages: [
    { id: 1, name: 'Main Switchboard', items: [
      { text: 'Enter Items', command: Cmd.AddForm, argument: 'Items' },
      { text: 'Browse "Items"', command: Cmd.EditForm, argument: 'Items' },
      { text: 'More...', command: Cmd.GoTo, argument: '2' },
      { text: 'Say hello', command: Cmd.RunCode, argument: 'SayHello' },
      { text: 'Design', command: Cmd.Design, argument: '' },
      { text: 'Leave', command: Cmd.Exit, argument: '' },
    ] },
    { id: 2, name: 'More', items: [{ text: 'Back', command: Cmd.GoTo, argument: '1' }] },
  ],
};

it('the switchboard form is a normal form with eight buttons and labels and plain VBA; the table keeps the items', async () => {
  await writeSwitchboard(vdb, MODEL, { reports: false });
  expect(await loadSwitchboard(vdb)).toEqual(MODEL);
  const rows = (await vdb.query('SELECT SwitchboardID, ItemNumber, ItemText, Command, Argument FROM [Switchboard Items] ORDER BY SwitchboardID, ItemNumber')).rows;
  expect(rows[0]).toEqual([1, 0, 'Main Switchboard', null, null]);
  expect(rows[1]).toEqual([1, 1, 'Enter Items', 2, 'Items']);
  expect(rows).toHaveLength(2 + 6 + 1);
  const f = parseForm((await vdb.getObject('form', SWITCHBOARD_FORM))!.data);
  expect(f.controls.filter(c => c.type === 'CommandButton').map(c => c.name)).toEqual(Array.from({ length: 8 }, (_, i) => `cmdItem${i + 1}`));
  expect(f.controls.filter(c => c.type === 'Label').map(c => c.name)).toEqual(['lblTitle', ...Array.from({ length: 8 }, (_, i) => `lblItem${i + 1}`)]);
  expect(f.props.HasModule).toBe(true);
  expect(f.code).toContain('Select Case CurrentPage');
  expect(f.code).toContain('DoCmd.OpenForm "Items", acNormal, , , acFormAdd');
  expect(f.code).toContain('DoCmd.OpenForm "Items", acNormal, , , acFormEdit');
  expect(f.code).toContain('Application.Run "SayHello"');
  expect(f.code).toContain('DoCmd.SelectObject acForm, , True');
  expect(f.code).toContain('DoCmd.Quit');
  expect(f.code).toContain('lblItem2.Caption = "Browse ""Items"""');
  // regenerating after an edit replaces the form and the rows
  const changed: SwModel = { pages: [{ id: 1, name: 'Home', items: [{ text: 'Only', command: Cmd.Exit, argument: '' }] }] };
  await writeSwitchboard(vdb, changed, { reports: false });
  expect(await loadSwitchboard(vdb)).toEqual(changed);
  expect((await vdb.query('SELECT COUNT(*) FROM [Switchboard Items]')).rows).toEqual([[2]]);
  expect(switchboardCode(emptyModel(), { reports: false })).toContain('Case 1');
  expect(generateSwitchboardForm(changed, { reports: false }).controls[0].props.Caption).toBe('Home');
});

it('the generated form compiles and its buttons do what the items say', async () => {
  await saveForm('Items', '', [ctl('TextBox', 'Name', { ControlSource: 'Name' })], 'Items');
  await vdb.execute("INSERT INTO Items (Name) VALUES ('Apple')");
  await vdb.saveObject('module', 'Hello', 'Public Function SayHello()\n    Debug.Print "hello from code"\nEnd Function\n');
  await writeSwitchboard(vdb, MODEL, { reports: false });
  const ws = workspace();
  await ws.load(vdb);
  await ws.openForm(SWITCHBOARD_FORM);
  await until(() => ws.openForms.length === 1 && ws.openForms[0].trace.includes('Form_Current'), 'the switchboard');
  const sb = ws.openForms[0];
  const cap = (n: string) => String(sb.ctl(n)!.obj.getMember('Caption', []));
  const vis = (n: string) => sb.ctl(n)!.obj.getMember('Visible', []);
  expect(cap('lblTitle')).toBe('Main Switchboard');
  expect([1, 2, 3, 4, 5, 6].map(i => cap(`lblItem${i}`))).toEqual(['Enter Items', 'Browse "Items"', 'More...', 'Say hello', 'Design', 'Leave']);
  expect([vis('cmdItem6'), vis('cmdItem7'), vis('lblItem8')]).toEqual([true, false, false]);
  const click = (n: string) => (sb.ctl(n)!.view!.el as HTMLElement).click();
  // Open Form in Add Mode: the Items form opens on a new record
  click('cmdItem1');
  await until(() => ws.openForms.some(f => f.name === 'Items'), 'the Items form');
  expect(ws.openForms.find(f => f.name === 'Items')!.isNewRecord).toBe(true);
  await ws.openForms.find(f => f.name === 'Items')!.close(false);
  // Open Form in Edit Mode (the label works too)
  click('lblItem2');
  await until(() => ws.openForms.some(f => f.name === 'Items'), 'the Items form again');
  expect(ws.openForms.find(f => f.name === 'Items')!.isNewRecord).toBe(false);
  await ws.openForms.find(f => f.name === 'Items')!.close(false);
  // Run Code, Design Application
  click('cmdItem4');
  await until(() => out.includes('hello from code'), 'Run Code');
  click('cmdItem5');
  await until(() => out.includes('<dbwindow>'), 'the Database Window');
  // Go to Switchboard: page 2
  click('cmdItem3');
  await until(() => cap('lblTitle') === 'More', 'page 2');
  expect(cap('lblItem1')).toBe('Back');
  expect(vis('cmdItem2')).toBe(false);
  click('cmdItem1');
  await until(() => cap('lblTitle') === 'Main Switchboard', 'page 1 again');
  // Exit Application
  click('cmdItem6');
  await until(() => out.includes('<quit>'), 'Quit');
  await ws.unload();
});

it('Application.Run errors for an unknown procedure (2517) and passes arguments', async () => {
  await vdb.saveObject('module', 'M', 'Public Sub Greet(who)\n    Debug.Print "hi " & who\nEnd Sub\n');
  const ws = workspace();
  await ws.load(vdb);
  expect((await ws.immediateLine('Application.Run "Greet", "bob"')).trim()).toBe('');
  expect(out).toBe('hi bob\n');
  expect((await ws.immediateLine('Application.Run "Nope"')).trim()).toMatch(/2517|can't find the procedure/);
  await ws.unload();
});
