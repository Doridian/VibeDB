import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 0)); };

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-dslk-'));
  vdb = await VdbFile.open(vdbApiOver(new NodeSqliteDb()), path.join(dir, 'T.vdb'));
  const store = new SchemaStore(vdb);
  await vdb.execute('CREATE TABLE Cities (CityID INTEGER PRIMARY KEY, CityName TEXT)');
  await vdb.execute("INSERT INTO Cities VALUES (1, 'Berlin'), (2, 'Boston')");
  await store.create({
    name: 'P',
    fields: [
      newField('ID', 'autonumber'),
      { ...newField('City', 'number'), lookup: { displayControl: 'combobox', rowSourceType: 'table', rowSource: 'SELECT CityID, CityName FROM Cities ORDER BY CityName', boundColumn: 1, columnCount: 2, columnWidths: '0;1440', limitToList: true } },
    ],
    indexes: [{ name: 'PrimaryKey', primary: true, unique: true, fields: [{ name: 'ID' }] }],
  });
  await vdb.execute('INSERT INTO P (City) VALUES (1)');
  host = document.createElement('div');
  document.body.append(host);
  errors.length = 0;
  ds = await openDatasheet({ mdiHost: host, vdb, schema: store, table: 'P', offset: 0, onError: e => errors.push(e) });
});
afterEach(async () => {
  host.remove();
  await vdb.close();
  fs.rmSync(dir, { recursive: true, force: true });
  expect(errors).toEqual([]);
});

describe('lookup cells', () => {
  it('completes typed text with the first matching item', async () => {
    editor().dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    await settle();
    editor().value = 'Bo';
    editor().setSelectionRange(2, 2);
    editor().dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'o' }));
    expect(editor().value).toBe('Boston');
    expect([editor().selectionStart, editor().selectionEnd]).toEqual([2, 6]);
  });

  it('reads the list again when the editor gets the focus', async () => {
    editor().dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    await settle();
    await vdb.execute("INSERT INTO Cities VALUES (3, 'Bonn')");
    editor().dispatchEvent(new FocusEvent('focus'));
    await settle();
    editor().value = 'Bon';
    editor().setSelectionRange(3, 3);
    editor().dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'n' }));
    expect(editor().value).toBe('Bonn');
  });
});
