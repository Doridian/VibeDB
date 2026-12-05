// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { vdbApiOver } from '../src/backend/vdbApi';
import { VdbFile } from '../src/db/vdbFile';
import { SchemaStore } from '../src/schema/schemaStore';
import { inferField, saveEnteredData, usedColumns, ENTRY_ROWS } from '../src/tableDesign/dataEntryModel';
import { openDataEntry } from '../src/tableDesign/dataEntry';
import { openTableWizard } from '../src/tableDesign/tableWizard';
import { SAMPLE_TABLES, choiceProblems, tableFromChoice } from '../src/tableDesign/sampleTables';
import type { SavePrompts } from '../src/tableDesign/saveFlow';
import { NodeSqliteDb } from './support/nodeSqliteDb';

let dir: string;
let vdb: VdbFile;
let store: SchemaStore;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-entry-'));
  vdb = await VdbFile.open(vdbApiOver(new NodeSqliteDb()), path.join(dir, 'T.vdb'));
  store = new SchemaStore(vdb);
  document.body.innerHTML = '';
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const prompts = (name: string | null, key: boolean | null): SavePrompts => ({
  askName: async () => name, askCreateKey: async () => key, confirmLoss: async () => true,
  showProblems: async () => {}, showError: async e => { throw e; },
});
const col = (name: string, ...cells: string[]) => ({ name, cells: [...cells, ...Array(ENTRY_ROWS - cells.length).fill('')] });

describe('inferField', () => {
  it('guesses types', () => {
    expect(inferField('a', ['1', '2', '', '-3'])).toMatchObject({ type: 'number', numberSize: 'long' });
    expect(inferField('a', ['1', '2.5'])).toMatchObject({ type: 'number', numberSize: 'double' });
    expect(inferField('a', ['5000000000'])).toMatchObject({ type: 'number', numberSize: 'double' });
    expect(inferField('a', ['1/2/2000', '3/4/2001'])).toMatchObject({ type: 'datetime' });
    expect(inferField('a', ['Yes', 'no'])).toMatchObject({ type: 'yesno' });
    expect(inferField('a', ['007'])).toMatchObject({ type: 'text' });
    expect(inferField('a', ['abc', '12'])).toMatchObject({ type: 'text', size: 50 });
    expect(inferField('a', ['x'.repeat(80)])).toMatchObject({ type: 'text', size: 100 });
    expect(inferField('a', ['x'.repeat(200)])).toMatchObject({ type: 'text', size: 255 });
    expect(inferField('a', ['x'.repeat(300)])).toMatchObject({ type: 'memo' });
  });
  it('drops empty columns and rows', () => {
    const u = usedColumns([col('A', '1', '', '3'), col('B'), col('C', '', 'x')]);
    expect(u).toEqual([{ name: 'A', texts: ['1', '', '3'] }, { name: 'C', texts: ['', 'x', ''] }].map(c => ({ ...c, texts: c.name === 'A' ? ['1', '', '3'] : ['', 'x', ''] })));
  });
});

describe('saveEnteredData', () => {
  it('creates the table with a key and inserts the rows', async () => {
    const cols = [col('Name', 'Ann', 'Bob'), col('Age', '31', '42'), col('Born', '1/2/1990'), col('Empty')];
    const r = await saveEnteredData(cols, store, vdb, prompts('People', true));
    expect(r).toEqual({ result: 'saved', name: 'People' });
    const def = (await store.get('People'))!;
    expect(def.fields.map(f => [f.name, f.type])).toEqual([['ID', 'autonumber'], ['Name', 'text'], ['Age', 'number'], ['Born', 'datetime']]);
    expect(def.indexes.some(i => i.primary)).toBe(true);
    const rows = (await vdb.query('SELECT ID, Name, Age, Born FROM People ORDER BY ID')).rows;
    expect(rows.length).toBe(2);
    expect(rows[0].slice(0, 3)).toEqual([1, 'Ann', 31]);
    expect(rows[1].slice(1)).toEqual(['Bob', 42, null]);
  });
  it('without a key, and cancelling', async () => {
    expect((await saveEnteredData([col('A', 'x')], store, vdb, prompts('T1', false))).result).toBe('saved');
    expect((await store.get('T1'))!.indexes).toEqual([]);
    expect((await saveEnteredData([col('A', 'x')], store, vdb, prompts(null, false))).result).toBe('cancelled');
    expect((await saveEnteredData([col('A', 'x')], store, vdb, prompts('T2', null))).result).toBe('cancelled');
    expect(await store.get('T2')).toBeNull();
    expect((await saveEnteredData([col('A')], store, vdb, prompts('T3', false))).result).toBe('empty');
  });
  it('refuses duplicate column names', async () => {
    const shown: string[][] = [];
    const p = { ...prompts('T', false), showProblems: async (m: string[]) => { shown.push(m); } };
    expect((await saveEnteredData([col('A', 'x'), col('a', 'y')], store, vdb, p)).result).toBe('failed');
    expect(shown[0][0]).toMatch(/more than once/);
  });
});

describe('data entry window', () => {
  it('shows Field1..Field10, renames a heading and saves', async () => {
    const host = document.body.appendChild(document.createElement('div'));
    const saved: string[] = [];
    const w = await openDataEntry({ mdiHost: host, schema: store, vdb, offset: 0, onSaved: n => saved.push(n), onError: e => { throw e; } });
    const heads = [...w.win.body.querySelectorAll('th.de-head')];
    expect(heads.map(t => t.textContent)).toEqual(Array.from({ length: 10 }, (_, i) => `Field${i + 1}`));
    heads[0].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const ren = heads[0].querySelector('input')!;
    ren.value = 'City';
    ren.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(heads[0].textContent).toBe('City');
    const cell = w.win.body.querySelector<HTMLInputElement>('input[data-r="0"][data-c="0"]')!;
    cell.value = 'Paris';
    cell.dispatchEvent(new Event('input', { bubbles: true }));
    expect(w.dirty).toBe(true);
    const done = w.save();
    const press = async (label: string) => vi.waitFor(() => {
      const b = [...[...document.querySelectorAll('.dlg98-overlay')].pop()!.querySelectorAll('button')].find(x => x.textContent === label)!;
      b.click();
    });
    await vi.waitFor(() => { if (!document.querySelector('.dlg98-input')) throw new Error('no name box'); });
    (document.querySelector('.dlg98-input') as HTMLInputElement).value = 'Cities';
    await press('OK');
    await press('No');
    expect(await done).toBe(true);
    expect(saved).toEqual(['Cities']);
    expect((await vdb.query('SELECT City FROM Cities')).rows).toEqual([['Paris']]);
  });
});

describe('table wizard', () => {
  it('has original sample tables', () => {
    expect(SAMPLE_TABLES.length).toBeGreaterThanOrEqual(6);
    for (const s of SAMPLE_TABLES) expect(s.fields.length).toBeGreaterThanOrEqual(10);
  });
  it('builds tables from a choice', () => {
    const emp = SAMPLE_TABLES.find(s => s.name === 'Employees')!;
    const def = tableFromChoice({ tableName: 'Staff', fields: emp.fields.slice(1, 4).map(f => ({ ...f })), key: 'auto' });
    expect(def.fields[0]).toMatchObject({ name: 'ID', type: 'autonumber' });
    expect(def.indexes[0].fields).toEqual([{ name: 'ID' }]);
    const own = tableFromChoice({ tableName: 'Staff', fields: emp.fields.slice(0, 3).map(f => ({ ...f })), key: 'auto' });
    expect(own.fields.length).toBe(3);
    expect(own.indexes[0].fields).toEqual([{ name: 'EmployeeID' }]);
    expect(tableFromChoice({ tableName: 'S', fields: [{ name: 'x', type: 'text' }], key: 'none' }).indexes).toEqual([]);
    expect(choiceProblems({ tableName: '', fields: [], key: 'none' }, false).length).toBe(2);
    expect(choiceProblems({ tableName: 'a', fields: [{ name: 'x', type: 'text' }, { name: 'X', type: 'text' }], key: 'none' }, true).length).toBe(2);
  });
  it('runs through the dialog and creates the table', async () => {
    const created: [string, string][] = [];
    const run = openTableWizard({ doc: document, schema: store, onCreated: (n, v) => created.push([n, v]) });
    const overlay = () => [...document.querySelectorAll('.dlg98-overlay')].pop()!;
    const btn = (label: string) => [...overlay().querySelectorAll('button')].find(x => x.textContent === label)! as HTMLButtonElement;
    await vi.waitFor(() => { if (!document.querySelector('.tw')) throw new Error('not open'); });
    expect(btn('Next >').disabled).toBe(true);
    btn('>>' ).click();
    expect(btn('Next >').disabled).toBe(false);
    expect(overlay().querySelectorAll('.tw-col')[3].querySelectorAll('.tw-item').length).toBe(SAMPLE_TABLES[0].fields.length);
    btn('<<').click();
    expect(btn('Next >').disabled).toBe(true);
    // double-click moves a single field
    overlay().querySelectorAll('.tw-col')[1].querySelectorAll('.tw-item')[1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    overlay().querySelectorAll('.tw-col')[1].querySelectorAll('.tw-item')[1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    btn('Next >').click();
    await vi.waitFor(() => { if (!overlay().querySelector('.tw-name')) throw new Error('page 2'); });
    const name = overlay().querySelector<HTMLInputElement>('.tw-name')!;
    name.value = 'Friends';
    name.dispatchEvent(new Event('input'));
    btn('Next >').click();
    await vi.waitFor(() => { if (!overlay().textContent!.includes('That is all')) throw new Error('page 3'); });
    btn('Finish').click();
    await run;
    expect(created).toEqual([['Friends', 'design']]);
    const def = (await store.get('Friends'))!;
    expect(def.fields.map(f => f.name)).toEqual(['ID', 'FirstName', 'LastName']);
  });
});
