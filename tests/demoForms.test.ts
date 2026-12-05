// @vitest-environment jsdom
// The Vibe Traders sample's Main Menu opens the other forms through DoCmd; its module's functions run in the Immediate window.
import { afterAll, beforeAll, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Backend } from '@vb/backend/backend';
import { vdbApiOver } from '../src/backend/vdbApi';
import { VdbFile } from '../src/db/vdbFile';
import { createVibeTraders } from '../src/demo/vibeTraders';
import { VbaWorkspace } from '../src/vba/vbaWorkspace';
import { NodeSqliteDb } from './support/nodeSqliteDb';

const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() {} };
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => rect as DOMRect;
const tick = () => new Promise(r => setTimeout(r, 0));
async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 3000 && !cond(); i++) await tick();
  if (!cond()) throw new Error(`timed out waiting for ${what}`);
}

let dir: string, vdb: VdbFile, ws: VbaWorkspace, out = '';
const errors: string[] = [];
beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-demoforms-'));
  vdb = await VdbFile.open(vdbApiOver(new NodeSqliteDb()), path.join(dir, 'Vibe Traders.vdb'));
  await createVibeTraders(vdb);
  const mdi = document.body.appendChild(document.createElement('div'));
  ws = new VbaWorkspace({
    mdiHost: mdi, backend: new NodeSqliteDb() as unknown as Backend,
    immediate: () => ({ print: (t, nl) => { out += nl ? `${t}\n` : t; }, show() {}, focus() {} }),
    onError: e => { errors.push(String(e)); },
  });
  await ws.load(vdb);
}, 60000);
afterAll(async () => {
  await ws.unload();
  await vdb.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

it('the Main Menu shows counts and opens the other forms; Close closes it', async () => {
  await ws.openForm('Main Menu');
  await until(() => ws.openForms[0]?.trace.includes('Form_Current'), 'the menu');
  const menu = ws.openForms[0];
  expect(String(menu.ctlProp(menu.ctl('lblInfo')!, 'Caption'))).toMatch(/^90 customers\r\n\d+ orders to ship\r\n\d+ products to reorder$/);
  (menu.ctl('cmdCustomers')!.view!.el as HTMLElement).click();
  await until(() => ws.openForms.some(f => f.name === 'Customers' && f.trace.includes('Form_Current')), 'Customers');
  (menu.ctl('cmdCustomers')!.view!.el as HTMLElement).click();   // already open: focused, not opened twice
  (menu.ctl('cmdNewOrder')!.view!.el as HTMLElement).click();
  await until(() => ws.openForms.some(f => f.name === 'Orders' && f.trace.includes('Form_Current')), 'Orders');
  expect(ws.openForms.filter(f => f.name === 'Customers')).toHaveLength(1);
  expect(ws.openForms.find(f => f.name === 'Orders')!.isNewRecord).toBe(true);
  expect(await ws.immediateLine('? Forms.Count & " " & CountOrders(DMin("CustomerID", "Customers")) & " " & CompanyOf(DMin("CustomerID", "Customers"))')).toMatch(/^3 [1-9]\d* \S/);
  (menu.ctl('cmdClose')!.view!.el as HTMLElement).click();
  await until(() => !ws.openForms.includes(menu), 'the menu to close');
  expect(errors).toEqual([]);
});
