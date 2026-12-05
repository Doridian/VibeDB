// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { vdbApiOver } from '../src/backend/vdbApi';
import { VdbFile } from '../src/db/vdbFile';
import { SchemaStore } from '../src/schema/schemaStore';
import { fieldIndexed, newField } from '../src/schema/types';
import { openTableDesign, type TableDesign, type TableDesignOptions } from '../src/tableDesign/tableDesign';
import { NodeSqliteDb } from './support/nodeSqliteDb';

let dir: string;
let vdb: VdbFile;
let store: SchemaStore;
let host: HTMLElement;
const saved: string[] = [];
const datasheets: string[] = [];

const open = (table: string | null): Promise<TableDesign> => {
  const o: TableDesignOptions = {
    mdiHost: host, schema: store, vdb, table, offset: 0,
    onSaved: n => saved.push(n), openDatasheet: n => datasheets.push(n), onError: e => { throw e; },
  };
  return openTableDesign(o);
};

/** Presses the button named `label` of the dialog that is (or soon will be) open. */
async function press(label: string, text?: RegExp): Promise<void> {
  await vi.waitFor(() => {
    const overlay = [...document.querySelectorAll('.dlg98-overlay')].pop();
    if (!overlay) throw new Error('no dialog');
    if (text && !text.test(overlay.textContent ?? '')) throw new Error(`dialog says: ${overlay.textContent}`);
    const b = [...overlay.querySelectorAll('button')].find(x => x.textContent === label);
    if (!b) throw new Error(`no ${label} button`);
    b.click();
  });
}

const change = (input: HTMLInputElement, value: string) => {
  input.value = value;
  input.dispatchEvent(new Event('change', { bubbles: true }));
};
const nameInputs = (w: TableDesign) => [...w.win.body.querySelectorAll<HTMLInputElement>('input[data-col=name]')];
const ctrlS = (w: TableDesign) => w.win.el.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
const toolbar = (w: TableDesign, title: string) => w.win.body.querySelector<HTMLButtonElement>(`button[title="${title}"]`)!;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-tdwin-'));
  vdb = await VdbFile.open(vdbApiOver(new NodeSqliteDb()), path.join(dir, 'T.vdb'));
  store = new SchemaStore(vdb);
  host = document.createElement('div');
  document.body.replaceChildren(host);
  saved.length = 0;
  datasheets.length = 0;
  await store.create({
    name: 'People',
    fields: [newField('ID', 'autonumber'), { ...newField('Name'), size: 20 }, newField('Age', 'number')],
    indexes: [{ name: 'PrimaryKey', primary: true, unique: true, fields: [{ name: 'ID' }] }],
  });
  await vdb.execute("INSERT INTO People (Name, Age) VALUES ('Ann', 30)");
});
afterEach(async () => {
  await vdb.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('Table Design window', () => {
  it('shows the fields, the key and the properties of the current field', async () => {
    const w = await open('People');
    expect(w.win.el.querySelector('.title-bar-text')!.textContent).toBe('People : Table');
    expect(nameInputs(w).slice(0, 4).map(i => i.value)).toEqual(['ID', 'Name', 'Age', '']);
    expect(w.win.body.querySelectorAll('td.td-sel svg').length).toBe(1);   // the key on ID
    expect(w.win.body.textContent).toContain('Indexed');
    expect(w.dirty).toBe(false);
  });

  it('renames a field and saves it with Ctrl+S, keeping the data', async () => {
    const w = await open('People');
    change(nameInputs(w)[1], 'FullName');
    expect(w.dirty).toBe(true);
    ctrlS(w);
    await vi.waitFor(() => expect(saved).toEqual(['People']));
    expect((await vdb.query('SELECT FullName FROM People')).rows).toEqual([['Ann']]);
    expect(w.dirty).toBe(false);
  });

  it('edits the Indexed property through the property sheet', async () => {
    const w = await open('People');
    nameInputs(w)[1].dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    const row = w.win.body.querySelector<HTMLElement>('[data-prop=indexed]')!;
    const input = row.querySelector('input')!;
    change(input, 'Yes (No Duplicates)');
    expect(await w.save()).toBe(true);
    expect(fieldIndexed((await store.get('People'))!, 'Name')).toBe('unique');
  });

  it('closing with changes asks, and No closes without saving', async () => {
    const w = await open('People');
    change(nameInputs(w)[1], 'Other');
    w.win.close();
    await press('Cancel', /save changes to the design of table 'People'/);
    expect(host.contains(w.win.el)).toBe(true);
    w.win.close();
    await press('No');
    await vi.waitFor(() => expect(host.contains(w.win.el)).toBe(false));
    expect((await store.get('People'))!.fields[1].name).toBe('Name');
  });

  it('a new table: type a field, save, name it, decline the key', async () => {
    const w = await open(null);
    expect(w.win.el.querySelector('.title-bar-text')!.textContent).toBe('Table1 : Table');
    change(nameInputs(w)[0], 'Title');
    const save = w.save();
    await press('OK', /name for the new table/);
    await press('No', /no primary key/);
    expect(await save).toBe(true);
    expect(saved).toEqual(['Table1']);
    expect((await store.get('Table1'))!.fields.map(f => f.name)).toEqual(['Title']);
    expect(w.win.el.querySelector('.title-bar-text')!.textContent).toBe('Table1 : Table');
  });

  it('Datasheet View on a clean table opens it directly', async () => {
    const w = await open('People');
    toolbar(w, 'Datasheet View').click();
    await vi.waitFor(() => expect(datasheets).toEqual(['People']));
  });

  it('Delete Rows on a field with data asks first', async () => {
    const w = await open('People');
    const sel = w.win.body.querySelectorAll<HTMLElement>('td.td-sel')[2];   // Age
    sel.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    toolbar(w, 'Delete Rows').click();
    await press('Yes', /permanently delete the selected field/);
    await vi.waitFor(() => expect(nameInputs(w).slice(0, 3).map(i => i.value)).toEqual(['ID', 'Name', '']));
    expect(w.dirty).toBe(true);
  });

  it('Primary Key moves the key to the selected row', async () => {
    const w = await open('People');
    const sels = w.win.body.querySelectorAll<HTMLElement>('td.td-sel');
    sels[1].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    toolbar(w, 'Primary Key').click();
    await vi.waitFor(() => expect(w.win.body.querySelectorAll('td.td-sel')[1].querySelector('svg')).not.toBeNull());
    expect(w.win.body.querySelectorAll('td.td-sel')[0].querySelector('svg')).toBeNull();
  });
});
