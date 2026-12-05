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
let store: SchemaStore;
let host: HTMLElement;
let ds: Datasheet;
const errors: unknown[] = [];

const editor = () => ds.win.el.querySelector<HTMLTextAreaElement>('.ds-editor')!;
const key = (k: string, o: KeyboardEventInit = {}) => editor().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
const type = (text: string) => { editor().value = text; editor().dispatchEvent(new Event('input', { bubbles: true })); };
const rows = async () => (await vdb.query('SELECT Name, Age, Member FROM People ORDER BY ID')).rows;
const navCount = () => ds.win.el.querySelector('.ds-nav-count')!.textContent;
const navPos = () => ds.win.el.querySelector<HTMLInputElement>('.ds-nav-pos')!.value;
const dialog = () => document.querySelector('.dlg98');
async function press(label: string): Promise<void> {
  await vi.waitFor(() => expect(dialog()).not.toBeNull());
  [...dialog()!.querySelectorAll('button')].find(b => b.textContent === label)!.click();
  await vi.waitFor(() => expect(dialog()).toBeNull());
}
/** Lets queued grid work run (node:sqlite answers within a few ticks). */
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 0)); };
const newRecordButton = () => ds.win.el.querySelector<HTMLElement>('.ds-nav-btn[title="New Record"]')!;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-dsui-'));
  vdb = await VdbFile.open(vdbApiOver(new NodeSqliteDb()), path.join(dir, 'T.vdb'));
  store = new SchemaStore(vdb);
  await store.create({
    name: 'People',
    fields: [
      newField('ID', 'autonumber'),
      { ...newField('Name'), size: 20, required: true },
      { ...newField('Age', 'number'), validationRule: '>0', validationText: 'Age must be positive.' },
      newField('Member', 'yesno'),
    ],
    indexes: [{ name: 'PrimaryKey', primary: true, unique: true, fields: [{ name: 'ID' }] }],
  });
  await vdb.execute("INSERT INTO People (Name, Age) VALUES ('Ann', 30), ('Bob', 40)");
  host = document.createElement('div');
  document.body.append(host);
  errors.length = 0;
  ds = await openDatasheet({ mdiHost: host, vdb, schema: store, table: 'People', offset: 0, onError: e => errors.push(e) });
});

afterEach(async () => {
  host.remove();
  document.querySelectorAll('.dlg98-overlay').forEach(e => e.remove());
  await vdb.close();
  fs.rmSync(dir, { recursive: true, force: true });
  expect(errors).toEqual([]);
});

describe('Datasheet', () => {
  it('shows the records with captions, record selectors and the new-record row', async () => {
    const heads = [...ds.win.el.querySelectorAll('.ds-hcell')].map(e => e.textContent);
    expect(heads).toEqual(['ID', 'Name', 'Age', 'Member']);
    const cell = (r: number, c: number) => ds.win.el.querySelector(`.ds-cell[data-row="${r}"][data-col="${c}"]`)?.textContent;
    expect(cell(1, 1)).toBe('Bob');
    expect(cell(2, 0)).toBe('(AutoNumber)');
    expect(ds.win.el.querySelector('.ds-row.ds-new')).not.toBeNull();
    expect(navCount()).toBe(' of 2');
    expect(navPos()).toBe('1');
  });

  it('saves a changed record when it is left', async () => {
    key('Tab');
    await settle();
    expect(editor().value).toBe('Ann');
    type('Anna');
    key('ArrowDown');
    await settle();
    expect(await rows()).toEqual([['Anna', 30, 0], ['Bob', 40, 0]]);
    expect(navPos()).toBe('2');
  });

  it('keeps the focus in a cell whose value breaks the validation rule', async () => {
    key('Tab'); key('Tab');
    await settle();
    type('-5');
    key('Tab');
    await vi.waitFor(() => expect(dialog()?.textContent).toContain('Age must be positive.'));
    await press('OK');
    await settle();
    expect(editor().value).toBe('-5');
    expect(ds.win.el.querySelector('.ds-hcell.current')?.textContent).toBe('Age');
    key('Escape');   // undoes the field
    expect(editor().value).toBe('30');
    expect(await ds.commit()).toBe(true);
  });

  it('refuses a value that is not a number', async () => {
    key('Tab'); key('Tab');
    await settle();
    type('abc');
    const committed = ds.commit();
    await press('OK');
    expect(await committed).toBe(false);
  });

  it('adds a record in the new-record row', async () => {
    key('End', { ctrlKey: true });
    await settle();
    expect(navPos()).toBe('2');
    newRecordButton().click();
    key('Tab');
    await settle();
    expect(navPos()).toBe('3');
    type('Cy');
    expect(navCount()).toBe(' of 3');
    expect(ds.win.el.querySelector('.ds-row.ds-new .ds-sel')).not.toBeNull();
    key('Tab');
    await settle();
    type('22');
    key('Enter', { shiftKey: true });
    await settle();
    expect(await rows()).toEqual([['Ann', 30, 0], ['Bob', 40, 0], ['Cy', 22, 0]]);
    expect(navCount()).toBe(' of 3');
  });

  it('says a required field is missing when a new record is saved', async () => {
    newRecordButton().click();
    key('Tab'); key('Tab');
    await settle();
    type('5');   // Age, Name left empty
    const committed = ds.commit();
    await vi.waitFor(() => expect(dialog()?.textContent).toContain("You must enter a value in the 'Name' field."));
    await press('OK');
    expect(await committed).toBe(false);
  });

  it('undoes the field with Esc and the record with a second Esc', async () => {
    key('Tab');
    await settle();
    type('Zed');
    key('Tab');
    await settle();
    type('99');
    expect(ds.win.el.querySelector('.ds-sel[data-row="0"]')!.innerHTML).toContain('svg');
    key('Escape');
    expect(editor().value).toBe('30');
    key('Escape');
    key('ArrowDown');
    await settle();
    expect(await rows()).toEqual([['Ann', 30, 0], ['Bob', 40, 0]]);
  });

  it('toggles Yes/No with the space bar', async () => {
    key('End');
    await settle();
    key(' ');
    key('ArrowDown');
    await settle();
    expect((await rows())[0][2]).toBe(1);
  });

  it('deletes selected records after asking', async () => {
    key(' ', { shiftKey: true });
    key('Delete');
    await vi.waitFor(() => expect(dialog()?.textContent).toContain('You are about to delete 1 record(s).'));
    await press('Yes');
    await settle();
    expect(await rows()).toEqual([['Bob', 40, 0]]);
    expect(navCount()).toBe(' of 1');
  });

  it('filters by selection and shows it in the navigation bar', async () => {
    key('ArrowDown');
    key('Tab');
    await settle();
    ds.win.el.querySelectorAll<HTMLElement>('.tb98-tool')[3].click();   // Filter By Selection
    await settle();
    expect(navCount()).toBe(' of 1 (Filtered)');
    expect(editor().value).toBe('Bob');
    ds.win.el.querySelectorAll<HTMLElement>('.tb98-tool')[5].click();   // Remove Filter/Sort
    await settle();
    expect(navCount()).toBe(' of 2');
  });

  it('re-reads the records on refresh', async () => {
    await vdb.execute("INSERT INTO People (Name, Age) VALUES ('Dee', 5)");
    await ds.refresh();
    expect(navCount()).toBe(' of 3');
  });
});
