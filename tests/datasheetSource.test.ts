import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { vdbApiOver } from '../src/backend/vdbApi';
import { VdbFile } from '../src/db/vdbFile';
import { SchemaStore } from '../src/schema/schemaStore';
import { DatasheetData } from '../src/datasheet/datasheetData';
import { NodeSqliteDb } from './support/nodeSqliteDb';

let dir: string;
let vdb: VdbFile;
let store: SchemaStore;

describe('DatasheetData over a SELECT', () => {
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-dss-'));
    vdb = await VdbFile.open(vdbApiOver(new NodeSqliteDb()), path.join(dir, 'T.vdb'));
    store = new SchemaStore(vdb);
    await vdb.execute('CREATE TABLE T (ID INTEGER PRIMARY KEY, Name TEXT, Age INTEGER)');
    await vdb.execute("INSERT INTO T (Name, Age) VALUES ('a', 5), ('b', 20), ('c', 30), ('d', NULL)");
  });
  afterEach(async () => { await vdb.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('is read-only, pages, sorts, filters and refreshes', async () => {
    const d = await DatasheetData.open(vdb, store, '', { title: 'Old', sql: 'SELECT Name, Age, Age * 2 AS Twice FROM T WHERE Age > ?1 OR ?1 IS NULL', params: [10] });
    expect(d.readOnly).toBe(true);
    expect(d.readOnlyReason).toBe('This Recordset is not updateable.');
    expect(d.fields.map(f => f.name)).toEqual(['Name', 'Age', 'Twice']);
    expect(d.count).toBe(2);
    await d.load(0, 2);
    expect(d.row(0)).toEqual(['b', 20, 40]);
    await d.setSort({ field: 'Name', descending: true });
    await d.load(0, 1);
    expect(d.row(0)![0]).toBe('c');
    await d.addFilter({ field: 'Age', value: 20 });
    expect(d.count).toBe(1);
    await vdb.execute("INSERT INTO T (Name, Age) VALUES ('e', 20)");
    await d.reload();
    expect(d.count).toBe(2);
    await d.removeFilterSort();
    await d.addFilter({ field: 'Name', value: 'A', like: 'start' });
    expect(d.count).toBe(0);
    await vdb.execute("INSERT INTO T (Name, Age) VALUES ('50%_off', 99), ('x50%_', 98)");
    await d.reload();
    await d.removeFilterSort();
    await d.addFilter({ field: 'Name', value: '%_', like: 'end' });
    expect(d.count).toBe(1);
    await d.removeFilterSort();
    await d.addFilter({ field: 'Name', value: '0%', like: 'any', exclude: true });
    expect(d.count).toBe(3);
    await d.removeFilterSort();
    await d.setForm([{ Name: 'x*' }, { Age: '>= 30' }]);
    expect(d.filtered).toBe(true);
    expect(d.count).toBe(3);   // Name x* (x50%_) or Age >= 30 (c, 50%_off, x50%_)
    await expect(d.setForm([{ Age: '>abc' }])).rejects.toThrow();
    await d.removeFilterSort();
    expect(d.filtered).toBe(false);
    await expect(d.insert({ Name: 'x' })).rejects.toThrow(/not updateable/);
  });
});

import { replaceText } from '../src/datasheet/datasheetData';
describe('replaceText', () => {
  it('replaces by Match mode', () => {
    expect(replaceText('Ada Lovelace', { what: 'ada lovelace', match: 'whole', matchCase: false }, 'X')).toBe('X');
    expect(replaceText('Ada Lovelace', { what: 'ada', match: 'whole', matchCase: false }, 'X')).toBeNull();
    expect(replaceText('banana', { what: 'AN', match: 'any', matchCase: false }, '_')).toBe('b__a');
    expect(replaceText('banana', { what: 'AN', match: 'any', matchCase: true }, '_')).toBeNull();
    expect(replaceText('banana', { what: 'ba', match: 'start', matchCase: false }, 'x')).toBe('xnana');
    expect(replaceText('abc', { what: '', match: 'any', matchCase: false }, 'x')).toBeNull();
  });
});
