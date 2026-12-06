import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import initSqlJs from 'sql.js';
import type { DatabaseApi } from '@vb/backend/backend';
import { vdbApiOver } from '../src/backend/vdbApi';
import { VdbFile } from '../src/db/vdbFile';
import { SchemaStore } from '../src/schema/schemaStore';
import { newField, type TableDef } from '../src/schema/types';
import { DatasheetData } from '../src/datasheet/datasheetData';
import { parseColumnWidths, parseValueList } from '../src/datasheet/lookup';
import { SqlJsDb, SqlJsStore } from '../src/dev/sqljsDb';
import { NodeSqliteDb } from './support/nodeSqliteDb';

const SQL = await initSqlJs();
let n = 0;
let dir: string;
let vdb: VdbFile;
let store: SchemaStore;

const BACKENDS: [string, () => { api: DatabaseApi; path: string }][] = [
  ['node:sqlite', () => ({ api: new NodeSqliteDb(), path: path.join(dir, 'Test.vdb') })],
  ['sql.js', () => ({ api: new SqlJsDb(new SqlJsStore(SQL, false)), path: `/dev/ds${++n}/Test.vdb` })],
];

function people(): TableDef {
  return {
    name: 'People',
    fields: [
      newField('ID', 'autonumber'),
      { ...newField('Name'), size: 20, required: true, caption: 'Full Name' },
      { ...newField('Code'), size: 8 },
      { ...newField('Age', 'number'), numberSize: 'integer' },
      { ...newField('City', 'number'), lookup: { displayControl: 'combobox', rowSourceType: 'table', rowSource: 'SELECT CityID, CityName FROM Cities ORDER BY CityName', boundColumn: 1, columnCount: 2, columnWidths: '0;1440' } },
      { ...newField('Size'), size: 1, lookup: { displayControl: 'combobox', rowSourceType: 'values', rowSource: 'S;Small;M;Medium;L;Large', columnCount: 2, columnWidths: '0;1000' } },
      newField('Photo', 'ole'),
    ],
    indexes: [
      { name: 'PrimaryKey', primary: true, unique: true, fields: [{ name: 'ID' }] },
      { name: 'Code', unique: true, fields: [{ name: 'Code' }] },
    ],
  };
}

describe('lookup parsing', () => {
  it('reads Column Widths and Value Lists', () => {
    expect(parseColumnWidths('0;1440', 3)).toEqual([0, 96, null]);
    expect(parseValueList('a;"b;c";\'d\'', 1)).toEqual([['a'], ['b;c'], ['d']]);
    expect(parseValueList('1;One;2;Two', 2)).toEqual([['1', 'One'], ['2', 'Two']]);
  });
});

describe.each(BACKENDS)('DatasheetData on %s', (_name, make) => {
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-ds-'));
    const b = make();
    vdb = await VdbFile.open(vdbApiOver(b.api), b.path);
    store = new SchemaStore(vdb);
    await vdb.execute('CREATE TABLE Cities (CityID INTEGER PRIMARY KEY, CityName TEXT)');
    await vdb.execute("INSERT INTO Cities VALUES (1, 'Berlin'), (2, 'Amsterdam')");
    await store.create(people());
  });
  afterEach(async () => {
    await vdb.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function fill(count: number): Promise<void> {
    await vdb.execute(`WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < ${count})
      INSERT INTO People (Name, Code, Age, City) SELECT 'P' || i, 'C' || i, i % 50, 1 + i % 2 FROM s`);
  }

  it('pages through many records by key', async () => {
    await fill(20000);
    const d = await DatasheetData.open(vdb, store, 'people');
    expect(d.count).toBe(20000);
    expect(d.readOnly).toBe(false);
    await d.load(15000, 15050);
    expect(d.row(15000)?.slice(0, 2)).toEqual([15001, 'P15001']);
    expect(d.row(14999)).toBeUndefined();
  });

  it('sorts and filters by selection', async () => {
    await fill(100);
    const d = await DatasheetData.open(vdb, store, 'People');
    await d.setSort({ field: 'Age', descending: true });
    await d.load(0, 1);
    expect(d.row(0)![3]).toBe(49);
    await d.addFilter({ field: 'Age', value: 10 });
    expect(d.count).toBe(2);
    expect(d.filtered).toBe(true);
    await d.addFilter({ field: 'name', value: 'p10', exclude: true });   // text compares without case
    expect(d.count).toBe(1);
    await d.removeFilterSort();
    expect(d.count).toBe(100);
    expect(d.sort).toBeNull();
  });

  it('inserts, updates only changed fields, and deletes', async () => {
    const d = await DatasheetData.open(vdb, store, 'People');
    const r = await d.insert({ Name: 'Ann', Code: null, Age: 30 });
    expect(r).toBe(0);
    expect(d.row(0)).toEqual([1, 'Ann', null, 30, 0, null, null]);
    await d.insert({ Name: 'Bob' });
    await vdb.execute("UPDATE People SET Code = 'X' WHERE Name = 'Ann'");   // a change elsewhere is not overwritten
    await d.update(0, { Age: 31 });
    expect(d.row(0)).toEqual([1, 'Ann', 'X', 31, 0, null, null]);
    await d.remove(0, 1);
    expect(d.count).toBe(1);
    expect((await vdb.query('SELECT Name FROM People')).rows).toEqual([['Bob']]);
  });

  it('says which field a constraint names', async () => {
    const d = await DatasheetData.open(vdb, store, 'People');
    await d.insert({ Name: 'Ann', Code: 'A' });
    const msg = async (p: Promise<unknown>) => { try { await p; return ''; } catch (e) { return d.errorText(e); } };
    expect(await msg(d.insert({ Name: 'Bob', Code: 'A' }))).toMatch(/duplicate values.*'Code'/);
    expect(await msg(d.insert({ Code: 'B' }))).toMatch(/'Full Name'/);
    expect(await msg(d.update(0, { Code: 'WAYTOOLONG' }))).toMatch(/'Code' field isn't valid/);
  });

  it('words a foreign key failure for deleting like Access, not as raw SQLite text', async () => {
    const d = await DatasheetData.open(vdb, store, 'People');
    const e = new Error('3201|FOREIGN KEY constraint failed');
    expect(d.errorText(e, true)).toBe('The record cannot be deleted or changed because a related table includes related records.');
    expect(d.errorText(e)).toMatch(/related record is required/);
  });

  it('shows and takes lookup text', async () => {
    const d = await DatasheetData.open(vdb, store, 'People');
    const city = 4, size = 5;
    expect(d.cellText(city, 2)).toBe('Amsterdam');
    expect(d.parseCell(city, 'berlin')).toEqual({ ok: true, value: 1 });
    expect(d.parseCell(city, 'Paris').ok).toBe(false);   // the key column is hidden: only items of the list
    expect(d.cellText(size, 'M')).toBe('Medium');
    expect(d.parseCell(size, 'Large')).toEqual({ ok: true, value: 'L' });
    expect(d.cellText(6, { blob: '' })).toBe('Long binary data');
  });

  it('finds text in a field or the whole table, wrapping around', async () => {
    await fill(30);
    const d = await DatasheetData.open(vdb, store, 'People');
    const o = { what: 'p2', field: 1, match: 'start' as const, matchCase: false };
    expect(await d.find(o, { row: 0, col: 1 })).toEqual({ row: 1, col: 1 });
    expect(await d.find(o, { row: 1, col: 1 })).toEqual({ row: 19, col: 1 });
    expect(await d.find(o, { row: 29, col: 1 })).toEqual({ row: 1, col: 1 });
    expect(await d.find({ what: 'amsterdam', field: null, match: 'whole', matchCase: false }, { row: 0, col: 0 })).toEqual({ row: 0, col: 4 });
    expect(await d.find({ ...o, matchCase: true }, { row: 0, col: 0 })).toBeNull();
  });

  it('identifies records of a table without rowid by its primary key', async () => {
    await vdb.execute('CREATE TABLE K (a TEXT, b INT, v TEXT, PRIMARY KEY (a, b)) WITHOUT ROWID');
    await vdb.execute("INSERT INTO K VALUES ('x', 1, 'one'), ('x', 2, 'two')");
    const d = await DatasheetData.open(vdb, store, 'K');
    expect(d.readOnly).toBe(false);
    await d.load(0, 2);
    await d.update(1, { b: 3, v: 'three' });
    expect(d.row(1)).toEqual(['x', 3, 'three']);
    await d.update(1, { v: 'drei' });   // found by its new key
    const i = await d.insert({ a: 'y', b: 1, v: 'new' });
    expect(d.keyOf(i)).toEqual(['y', 1]);
    await d.remove(0, 1);
    expect((await vdb.query('SELECT a, b, v FROM K ORDER BY a, b')).rows).toEqual([['x', 3, 'drei'], ['y', 1, 'new']]);
  });

  it('shows views read-only', async () => {
    await fill(5);
    await vdb.execute('CREATE VIEW Young AS SELECT Name, Age FROM People WHERE Age < 3');
    const d = await DatasheetData.open(vdb, store, 'Young');
    expect(d.readOnly).toBe(true);
    expect(d.count).toBe(2);
    await d.load(0, 2);
    expect(d.row(1)).toEqual(['P2', 2]);
    await expect(d.update(0, { Age: 1 })).rejects.toThrow(/read-only/);
  });
});
