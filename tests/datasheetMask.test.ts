import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { vdbApiOver } from '../src/backend/vdbApi';
import { VdbFile } from '../src/db/vdbFile';
import { SchemaStore } from '../src/schema/schemaStore';
import { newField } from '../src/schema/types';
import { openDatasheet, type Datasheet } from '../src/datasheet/datasheet';
import { NodeSqliteDb } from './support/nodeSqliteDb';

let dir: string;
let vdb: VdbFile;
let host: HTMLElement;
let ds: Datasheet;
const errors: unknown[] = [];

const editor = () => ds.win.el.querySelector<HTMLTextAreaElement>('.ds-editor')!;
const key = (k: string, o: KeyboardEventInit = {}) => editor().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
const typeKeys = (s: string) => { for (const c of s) key(c); };
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 0)); };
const dialog = () => document.querySelector('.dlg98');
const cell = (r: number, c: number) => ds.win.el.querySelector(`.ds-cell[data-row="${r}"][data-col="${c}"]`)?.textContent;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-dsmask-'));
  vdb = await VdbFile.open(vdbApiOver(new NodeSqliteDb()), path.join(dir, 'T.vdb'));
  const store = new SchemaStore(vdb);
  await store.create({
    name: 'P',
    fields: [
      newField('ID', 'autonumber'),
      { ...newField('Phone'), size: 15, inputMask: '(000) 000-0000' },
      { ...newField('Code'), size: 10, inputMask: '>LL-00;0;*' },
      { ...newField('Secret'), size: 20, inputMask: 'Password' },
    ],
    indexes: [{ name: 'PrimaryKey', primary: true, unique: true, fields: [{ name: 'ID' }] }],
  });
  await vdb.execute("INSERT INTO P (Phone, Code, Secret) VALUES ('5551234567', 'AB-12', 'hunter2')");
  host = document.createElement('div');
  document.body.append(host);
  errors.length = 0;
  ds = await openDatasheet({ mdiHost: host, vdb, schema: store, table: 'P', offset: 0, onError: e => errors.push(e) });
});
afterEach(async () => {
  host.remove();
  document.querySelectorAll('.dlg98-overlay').forEach(e => e.remove());
  await vdb.close();
  fs.rmSync(dir, { recursive: true, force: true });
  expect(errors).toEqual([]);
});

describe('masked datasheet cells', () => {
  it('shows masked and Password values in the cells', () => {
    expect(cell(0, 1)).toBe('(555) 123-4567');
    expect(cell(0, 2)).toBe('AB-12');
    expect(cell(0, 3)).toBe('*******');
  });

  it('fills slots as keys are typed and stores only typed characters', async () => {
    key('Tab');   // Phone of the first record
    await settle();
    expect(editor().value).toBe('(555) 123-4567');
    typeKeys('9');
    expect(editor().value).toBe('(9__) ___-____');
    typeKeys('a');   // not a digit: ignored
    typeKeys('87654321');
    expect(editor().value).toBe('(987) 654-321_');
    key('Backspace');
    expect(editor().value).toBe('(987) 654-32__');
    typeKeys('10');
    key('Enter', { shiftKey: true });
    await settle();
    expect((await vdb.query('SELECT Phone FROM P')).rows[0][0]).toBe('9876543210');
  });

  it('refuses to leave a cell whose required slots are empty', async () => {
    key('Tab');
    await settle();
    typeKeys('55');
    key('Tab');
    await vi.waitFor(() => expect(dialog()).not.toBeNull());
    expect(dialog()!.textContent).toMatch(/isn't appropriate for the input mask '\(000\) 000-0000'/);
    [...dialog()!.querySelectorAll('button')][0].click();
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(editor().value).toBe('(55_) ___-____');
  });

  it('stores literals with section 2 = 0 and applies upper case', async () => {
    key('Tab'); await settle();
    key('Tab'); await settle();   // Code
    typeKeys('xy');
    typeKeys('34');
    expect(editor().value).toBe('XY-34');
    key('Enter', { shiftKey: true });
    await settle();
    expect((await vdb.query('SELECT Code FROM P')).rows[0][0]).toBe('XY-34');
  });

  it('hides the Password text in the editor', async () => {
    key('Tab'); await settle(); key('Tab'); await settle(); key('Tab'); await settle();
    expect(editor().classList.contains('ds-password')).toBe(true);
    expect(editor().value).toBe('hunter2');
  });
});
