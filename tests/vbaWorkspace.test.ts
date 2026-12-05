// @vitest-environment jsdom
// The module workspace runs through VibeBasic's RunController: breakpoints, break mode, stepping, Locals, continue.
import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Backend } from '@vb/backend/backend';
import { getCodeWindow } from '@vb/ide/codeWindow';
import { vdbApiOver } from '../src/backend/vdbApi';
import { VdbFile } from '../src/db/vdbFile';
import { NEW_MODULE_TEXT, VbaWorkspace } from '../src/vba/vbaWorkspace';
import { NodeSqliteDb } from './support/nodeSqliteDb';

// jsdom has no layout; CodeMirror measures through Range rects
const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() {} };
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => rect as DOMRect;

const tick = () => new Promise(r => setTimeout(r, 0));
async function until(cond: () => boolean): Promise<void> { for (let i = 0; i < 500 && !cond(); i++) await tick(); }

let dir: string, vdb: VdbFile, ws: VbaWorkspace, out: string, locals: HTMLElement;
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-ws-'));
  document.body.innerHTML = '';
  vdb = await VdbFile.open(vdbApiOver(new NodeSqliteDb()), path.join(dir, 'Shop.vdb'));
  await vdb.execute('CREATE TABLE Items (ID INTEGER PRIMARY KEY, Name TEXT)');
  await vdb.execute("INSERT INTO Items (Name) VALUES ('a'), ('b')");
  out = '';
  const mdi = document.body.appendChild(document.createElement('div'));
  locals = document.body.appendChild(document.createElement('div'));
  const watch = document.body.appendChild(document.createElement('div'));
  ws = new VbaWorkspace({
    mdiHost: mdi, backend: new NodeSqliteDb() as unknown as Backend,
    immediate: () => ({ print: (t, nl) => { out += nl ? `${t}\n` : t; }, show() {}, focus() {} }),
    debug: { localsHost: locals, watchHost: watch, showPane() {} },
  });
});
afterEach(async () => {
  await ws.unload();
  await vdb.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

it('new modules start with Option Compare Database and Option Explicit, and run', async () => {
  expect(NEW_MODULE_TEXT).toBe('Option Compare Database\nOption Explicit\n\n');
  await ws.load(vdb);
  const name = await ws.newModule();
  const m = ws.modules.find(x => x.name === name)!;
  m.code = `${NEW_MODULE_TEXT}Sub Main()\n  Debug.Print "abc" = "ABC"\nEnd Sub\n`;
  await ws.runSub();
  await until(() => ws.mode === 'design');
  expect(out).toBe('True\n');
});

it('a breakpoint stops in break mode with Locals; F8 steps; F5 continues to the end', async () => {
  await vdb.saveObject('module', 'Module1', [
    'Option Compare Database',
    'Option Explicit',
    'Sub Count()',
    '  Dim n As Long',
    '  n = CurrentDb.OpenRecordset("SELECT COUNT(*) FROM Items").Fields(0)',
    '  n = n * 10',
    '  Debug.Print n',
    'End Sub',
  ].join('\n'));
  await ws.load(vdb);
  ws.openModule('Module1');
  const id = ws.modules[0].id;
  const cw = getCodeWindow(ws.ide, id)!;
  cw.gotoLine(4);   // the cursor in Count: Run Sub runs it
  expect(cw.toggleBreakpoint(6)).toBe(true);
  await ws.runSub();   // resolves on the break
  expect(ws.mode).toBe('break');
  expect(cw.win.el.querySelector('.cm-line.cm-vb-break')!.textContent).toBe('  n = n * 10');
  ws.actions.viewLocals?.();
  expect(locals.textContent).toMatch(/n\s*2/);
  ws.actions.stepInto?.();
  await until(() => cw.win.el.querySelector('.cm-line.cm-vb-break')?.textContent === '  Debug.Print n');
  expect(out).toBe('');
  ws.actions.start?.();   // F5 in break mode continues
  await until(() => ws.mode === 'design');
  expect(out).toBe(' 20 \n');
  expect(ws.currentSession).toBeNull();
});

it('F8 in design mode starts the Run Sub procedure and breaks on its first statement', async () => {
  await vdb.saveObject('module', 'Module1', 'Sub Main()\n  Debug.Print "one"\n  Debug.Print "two"\nEnd Sub\n');
  await ws.load(vdb);
  ws.actions.stepInto?.();
  await until(() => ws.mode === 'break');
  const cw = getCodeWindow(ws.ide, ws.modules[0].id)!;
  expect(cw.win.el.querySelector('.cm-line.cm-vb-break')!.textContent).toBe('  Debug.Print "one"');
  ws.stop();
  expect(ws.mode).toBe('design');
  expect(out).toBe('');
});
