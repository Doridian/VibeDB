// @vitest-environment jsdom
// Form modules on the code side: Form_<name> opens in a code window, handlers are added, and flushing writes the text
// back into the stored form without touching the rest of its design.
import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Backend } from '@vb/backend/backend';
import { getCodeWindow } from '@vb/ide/codeWindow';
import { vdbApiOver } from '../src/backend/vdbApi';
import { VdbFile } from '../src/db/vdbFile';
import { newForm, parseForm, serializeForm } from '../src/forms/formModel';
import { VbaWorkspace } from '../src/vba/vbaWorkspace';
import { NodeSqliteDb } from './support/nodeSqliteDb';

const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() {} };
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => rect as DOMRect;

let dir: string, vdb: VdbFile, ws: VbaWorkspace, notified: [string, string][];
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-fm-'));
  document.body.innerHTML = '';
  vdb = await VdbFile.open(vdbApiOver(new NodeSqliteDb()), path.join(dir, 'Shop.vdb'));
  notified = [];
  const mdi = document.body.appendChild(document.createElement('div'));
  ws = new VbaWorkspace({ mdiHost: mdi, backend: new NodeSqliteDb() as unknown as Backend, onFormCode: (f, c) => notified.push([f, c]) });
  await ws.load(vdb);
});
afterEach(async () => {
  await ws.unload();
  await vdb.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

it('opens a form module, adds handlers and writes them into the form', async () => {
  const f = newForm();
  f.props.Caption = 'Orders!';
  await vdb.saveObject('form', 'Orders', serializeForm(f));
  await ws.openFormModule('Orders', '', { name: 'Form_Load', params: '' });
  const m = ws.modules.find(x => x.name === 'Form_Orders')!;
  expect(m.kind).toBe('class');
  expect(m.code).toContain('Private Sub Form_Load()');
  expect(getCodeWindow(ws.ide, m.id)).toBeTruthy();
  await ws.openFormModule('Orders', 'ignored now', { name: 'Combo2_NotInList', params: 'NewData As String, Response As Integer' });
  expect(ws.formModuleCode('Orders')).toContain('Private Sub Combo2_NotInList(NewData As String, Response As Integer)');
  expect(ws.formModuleCode('Orders')).toContain('Private Sub Form_Load()');

  // the designer changed the stored form meanwhile: flushing keeps its design
  const stored = parseForm((await vdb.getObject('form', 'Orders'))!.data);
  stored.props.Caption = 'Changed in design';
  await vdb.saveObject('form', 'Orders', serializeForm(stored));
  await ws.flush();
  const after = parseForm((await vdb.getObject('form', 'Orders'))!.data);
  expect(after.props.Caption).toBe('Changed in design');
  expect(after.code).toContain('Combo2_NotInList');
  expect(after.props.HasModule).toBe(true);
  expect(notified).toHaveLength(1);
  expect(notified[0][0]).toBe('Orders');

  // rename and delete follow the form
  await vdb.renameObject('form', 'Orders', 'Sales');
  ws.renameFormModule('Orders', 'Sales');
  expect(ws.modules.some(x => x.name === 'Form_Sales')).toBe(true);
  ws.closeFormModule('Sales');
  expect(ws.modules.some(x => x.name.startsWith('Form_'))).toBe(false);
});
