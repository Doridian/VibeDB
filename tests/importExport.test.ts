import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { vdbApiOver } from '../src/backend/vdbApi';
import { VdbFile } from '../src/db/vdbFile';
import { SchemaStore } from '../src/schema/schemaStore';
import { QueryStore } from '../src/query/queryStore';
import { newField, type TableDef } from '../src/schema/types';
import { CSV_FORMAT, formatCell, parseDelimited, sniffDelimiter, writeDelimited } from '../src/importExport/csv';
import { decodeText } from '../src/importExport/fileText';
import { importText, inferColumns, newTableDef, planAppend, toTextTable, type ImportPlan } from '../src/importExport/textImport';
import { importMdbTables, mapColumn, mapValue, type MdbColumn, type MdbSource } from '../src/importExport/mdbImport';
import { SourceDb, importFromSource } from '../src/importExport/vdbImport';
import { DEFAULT_EXPORT, exportSqlite, resultToText, tableToText } from '../src/importExport/exportData';
import { NodeSqliteDb } from './support/nodeSqliteDb';

describe('csv', () => {
  it('parses quotes, embedded newlines, doubled qualifiers, BOM and CRLF', () => {
    const text = '﻿a,b,c\r\n"x, y","say ""hi""","line1\nline2"\r\n1,,3';
    expect(parseDelimited(text)).toEqual([['a', 'b', 'c'], ['x, y', 'say "hi"', 'line1\nline2'], ['1', '', '3']]);
  });
  it('handles a missing last newline, lone CR, blank lines and empty input', () => {
    expect(parseDelimited('a,b\rc,d')).toEqual([['a', 'b'], ['c', 'd']]);
    expect(parseDelimited('a\n\nb\n')).toEqual([['a'], [''], ['b']]);
    expect(parseDelimited('')).toEqual([]);
    expect(parseDelimited('a,\n,')).toEqual([['a', ''], ['', '']]);
    expect(parseDelimited('""\n')).toEqual([['']]);
  });
  it('supports other delimiters and no qualifier', () => {
    expect(parseDelimited('a;"b;c"\t1', { delimiter: ';', qualifier: '"' })).toEqual([['a', 'b;c\t1']]);
    expect(parseDelimited('"a"\tb', { delimiter: '\t', qualifier: '' })).toEqual([['"a"', 'b']]);
    expect(parseDelimited("'a,b',c", { delimiter: ',', qualifier: "'" })).toEqual([['a,b', 'c']]);
  });
  it('writes and round-trips', () => {
    const rows = [['n', 'v'], ['a,b', 'say "x"'], ['multi\nline', ' pad'], ['', 'é']];
    const text = writeDelimited(rows);
    expect(text).toContain('"a,b","say ""x"""');
    expect(parseDelimited(text)).toEqual(rows);
    expect(formatCell('plain', CSV_FORMAT)).toBe('plain');
    expect(writeDelimited([['a', 'b']], { ...CSV_FORMAT, newline: '\n', always: true })).toBe('"a","b"\n');
  });
  it('sniffs the delimiter and decodes Windows-1252', () => {
    expect(sniffDelimiter('a;b;c\n1;2;3')).toBe(';');
    expect(sniffDelimiter('a\tb\n1\t2')).toBe('\t');
    expect(sniffDelimiter('a,b\n1,2')).toBe(',');
    expect(decodeText(new Uint8Array([0x63, 0x61, 0x66, 0xe9]))).toBe('café');
    expect(decodeText(new TextEncoder().encode('naïve'))).toBe('naïve');
  });
});

let dir: string;
let api: ReturnType<typeof vdbApiOver>;
let vdb: VdbFile;
let schema: SchemaStore;
let queries: QueryStore;

const open = async (name: string) => {
  const v = await VdbFile.open(api, path.join(dir, name));
  return { v, s: new SchemaStore(v) };
};

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-impexp-'));
  api = vdbApiOver(new NodeSqliteDb());
  ({ v: vdb, s: schema } = await open('main.vdb'));
  queries = new QueryStore(vdb, schema);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const plan = (text: string, o: Partial<ImportPlan> & { names?: boolean } = {}): ImportPlan => {
  const t = toTextTable(parseDelimited(text), o.names ?? true);
  return { table: 'T', append: false, columns: inferColumns(t), key: { kind: 'none' }, data: t.data, firstRow: t.firstRow, ...o };
};
const rowsOf = async (t: string) => (await vdb.query(`SELECT * FROM "${t}"`)).rows;

describe('text import', () => {
  it('names columns, infers types and imports', async () => {
    const text = 'Name,Qty,Price,When,Active\nAnn,1,2.5,1/2/2000,yes\nBob,2,3,3/4/2001,no';
    const cols = inferColumns(toTextTable(parseDelimited(text), true));
    expect(cols.map(c => c.field.type)).toEqual(['text', 'number', 'number', 'datetime', 'yesno']);
    expect(cols[1].field.numberSize).toBe('long');
    expect(cols[2].field.numberSize).toBe('double');
    const r = await importText(vdb, schema, plan(text, { key: { kind: 'auto' } }));
    expect(r).toMatchObject({ table: 'T', imported: 2, failed: 0 });
    expect(await rowsOf('T')).toEqual([[1, 'Ann', 1, 2.5, '2000-01-02', 1], [2, 'Bob', 2, 3, '2001-03-04', 0]]);
    expect((await schema.get('T'))!.indexes[0]).toMatchObject({ primary: true });
  });
  it('without a header row fields are Field1...; names are made valid and unique', () => {
    expect(toTextTable(parseDelimited('1,2\n3,4'), false).names).toEqual(['Field1', 'Field2']);
    expect(toTextTable(parseDelimited('a.b,A,,a\n1,2,3,4'), true).names).toEqual(['a_b', 'A', 'Field3', 'a1']);
    expect(toTextTable(parseDelimited('a,b,c\n1\n2,3,4,5'), true).data).toEqual([['1', '', '', ''], ['2', '3', '4', '5']]);
  });
  it('rows that do not convert go to the errors table', async () => {
    const p = plan('id,n\n1,10\n2,abc\n3,30\n1,40', { key: { kind: 'field', name: 'id' } });
    p.columns[1].field = { ...newField('n', 'number'), numberSize: 'long' };
    const r = await importText(vdb, schema, p);
    expect(r).toMatchObject({ imported: 2, failed: 2, errorsTable: 'T_ImportErrors' });
    expect(await rowsOf('T')).toEqual([[1, 10], [3, 30]]);
    expect(await rowsOf('T_ImportErrors')).toEqual([['Type Conversion Failure', 'n', 3], ['Key Violation', '', 5]]);
    // appending the same rows again: every row clashes, and the errors table name is not reused
    const again = await importText(vdb, schema, { ...p, append: true });
    expect(again.errorsTable).toBe('T_ImportErrors1');
  });
  it('appends to an existing table by header name', async () => {
    const def: TableDef = { name: 'People', fields: [newField('ID', 'autonumber'), { ...newField('Name', 'text'), size: 10 }, { ...newField('Age', 'number'), numberSize: 'integer' }], indexes: [{ name: 'PrimaryKey', primary: true, unique: true, fields: [{ name: 'ID' }] }] };
    await schema.create(def);
    const t = toTextTable(parseDelimited('age,extra,NAME\n30,x,Ann\n40,y,A very long name here'), true);
    const { columns, unmatched } = planAppend((await schema.get('People'))!, t, true);
    expect(unmatched).toEqual(['extra']);
    const r = await importText(vdb, schema, { table: 'People', append: true, columns, key: { kind: 'none' }, data: t.data, firstRow: t.firstRow });
    expect(r).toMatchObject({ imported: 1, failed: 1, errorsTable: 'People_ImportErrors' });
    expect(await rowsOf('People')).toEqual([[1, 'Ann', 30]]);
  });
  it('picks an ID name that is free and skips columns', () => {
    const p = plan('ID,x\n1,2', { key: { kind: 'auto' } });
    p.columns[1].skip = true;
    const d = newTableDef(p);
    expect(d.fields.map(f => f.name)).toEqual(['ID1', 'ID']);
    expect(d.indexes[0].fields[0].name).toBe('ID1');
  });
});

const fakeMdb = (): MdbSource => {
  const tables: Record<string, { cols: MdbColumn[]; rows: Record<string, unknown>[] }> = {
    Customers: {
      cols: [
        { name: 'ID', type: 'long', size: 4, autoLong: true }, { name: 'Name', type: 'text', size: 100 },
        { name: 'Notes', type: 'memo', size: 0 }, { name: 'Joined', type: 'datetime', size: 8 }, { name: 'Active', type: 'boolean', size: 1 },
        { name: 'Balance', type: 'currency', size: 8 }, { name: 'Photo', type: 'ole', size: 0 }, { name: 'Files', type: 'complex', size: 4 },
      ],
      rows: [
        { ID: 1, Name: 'Ann', Notes: 'long text', Joined: new Date(Date.UTC(2000, 0, 31, 13, 45)), Active: true, Balance: '12.5000', Photo: new Uint8Array([1, 2, 255]), Files: [] },
        { ID: 2, Name: 'Bob', Notes: null, Joined: new Date(Date.UTC(2001, 1, 1)), Active: false, Balance: null, Photo: null, Files: [] },
      ],
    },
    MSysObjects: { cols: [{ name: 'x', type: 'long', size: 4 }], rows: [] },
  };
  return {
    getTableNames: o => (o?.systemTables ? Object.keys(tables) : ['Customers']),
    getTable: n => ({ rowCount: tables[n].rows.length, getColumns: () => tables[n].cols, getData: (o = {}) => tables[n].rows.slice(o.rowOffset ?? 0, (o.rowOffset ?? 0) + (o.rowLimit ?? 1e9)) }),
  };
};

describe('mdb import', () => {
  it('maps column types', () => {
    expect(mapColumn({ name: 'a', type: 'byte', size: 1 }, 0)).toMatchObject({ type: 'number', numberSize: 'byte' });
    expect(mapColumn({ name: 'a', type: 'integer', size: 2 }, 0)).toMatchObject({ type: 'number', numberSize: 'integer' });
    expect(mapColumn({ name: 'a', type: 'long', size: 4 }, 0)).toMatchObject({ type: 'number', numberSize: 'long' });
    expect(mapColumn({ name: 'a', type: 'long', size: 4, autoLong: true }, 0)).toMatchObject({ type: 'autonumber' });
    expect(mapColumn({ name: 'a', type: 'float', size: 4 }, 0)).toMatchObject({ numberSize: 'single' });
    expect(mapColumn({ name: 'a', type: 'double', size: 8 }, 0)).toMatchObject({ numberSize: 'double' });
    expect(mapColumn({ name: 'a', type: 'text', size: 100 }, 0)).toMatchObject({ type: 'text', size: 100 });
    expect(mapColumn({ name: 'a', type: 'text', size: 510 }, 0)).toMatchObject({ type: 'text', size: 255 });
    expect(mapColumn({ name: 'a', type: 'numeric', size: 17, precision: 10, scale: 2 }, 0)).toMatchObject({ numberSize: 'decimal', precision: 10, scale: 2 });
    expect(mapColumn({ name: 'a', type: 'boolean', size: 0 }, 0)).toMatchObject({ type: 'yesno' });
    expect(mapColumn({ name: 'a', type: 'complex', size: 4 }, 0)).toBeNull();
    expect(mapValue(newField('a', 'currency'), '12.5000')).toBe(12.5);
    expect(mapValue(newField('a', 'datetime'), new Date(Date.UTC(2000, 0, 31)))).toBe('2000-01-31');
    expect(mapValue(newField('a', 'yesno'), null)).toBe(0);
  });
  it('imports tables with rows, a key from the AutoNumber, and clashing names', async () => {
    const src = fakeMdb();
    const first = await importMdbTables(src, ['Customers'], schema, vdb);
    expect(first.failed).toEqual([]);
    expect(first.done[0]).toMatchObject({ table: 'Customers', rows: 2, skipped: ['Files'] });
    const second = await importMdbTables(src, ['Customers'], schema, vdb);
    expect(second.done[0].table).toBe('Customers1');
    const def = (await schema.get('Customers'))!;
    expect(def.fields.map(f => f.type)).toEqual(['autonumber', 'text', 'memo', 'datetime', 'yesno', 'currency', 'ole']);
    expect(def.indexes[0]).toMatchObject({ primary: true });
    const rows = await rowsOf('Customers');
    expect(rows[0].slice(0, 6)).toEqual([1, 'Ann', 'long text', '2000-01-31 13:45:00', 1, 12.5]);
    expect(rows[0][6]).toEqual({ blob: 'AQL/' });
    expect(rows[1].slice(1)).toEqual(['Bob', null, '2001-02-01', 0, null, null]);
  });
});

describe('vdb and sqlite import', () => {
  it('copies tables with their properties and rows, renames clashes, brings queries', async () => {
    const other = await open('other.vdb');
    await other.s.create({
      name: 'Items', indexes: [{ name: 'PrimaryKey', primary: true, unique: true, fields: [{ name: 'ID' }] }],
      fields: [newField('ID', 'autonumber'), { ...newField('Title', 'text'), size: 30, caption: 'The title' }, { ...newField('Price', 'currency'), format: 'Currency' }],
    });
    await other.v.execute("INSERT INTO Items (Title, Price) VALUES ('A', 1.5), ('B', 2)");
    await new QueryStore(other.v, other.s).save({ name: 'Cheap', sql: 'SELECT * FROM Items WHERE Price < 2' });
    await other.v.saveObject('module', 'Mod1', 'Sub X()\nEnd Sub');
    await other.v.close();
    await schema.create({ name: 'Items', fields: [newField('x', 'text')], indexes: [] });

    const src = await SourceDb.open(api, path.join(dir, 'other.vdb'));
    expect(src.isVdb).toBe(true);
    expect(await src.tables()).toEqual([{ name: 'Items', rows: 2 }]);
    expect((await src.objects()).map(o => `${o.kind}:${o.name}`)).toEqual(['module:Mod1', 'query:Cheap']);
    const out = await importFromSource(src, ['Items'], await src.objects(), schema, vdb);
    await src.close();
    expect(out.failed).toEqual([]);
    expect(out.tables[0]).toEqual({ table: 'Items1', rows: 2 });
    const def = (await schema.get('Items1'))!;
    expect(def.fields[1]).toMatchObject({ caption: 'The title', size: 30 });
    expect(def.fields[2]).toMatchObject({ type: 'currency', format: 'Currency' });
    expect(await rowsOf('Items1')).toEqual([[1, 'A', 1.5], [2, 'B', 2]]);
    expect((await vdb.getObject('query', 'Cheap'))?.data).toContain('Price < 2');
    expect((await vdb.getObject('module', 'Mod1'))?.data).toContain('Sub X');
  });
  it('reads a plain SQLite file without touching it', async () => {
    const p = path.join(dir, 'plain.sqlite');
    const raw = new NodeSqliteDb();
    const rid = await raw.dbOpen(p);
    await raw.dbExecute(rid, 'CREATE TABLE Pets (id INTEGER PRIMARY KEY, name TEXT NOT NULL, born DATE, ok BOOLEAN)', []);
    await raw.dbExecute(rid, "INSERT INTO Pets (name, born, ok) VALUES ('Rex', '2020-05-06', 1)", []);
    await raw.dbClose(rid);
    const src = await SourceDb.open(api, p);
    expect(src.isVdb).toBe(false);
    expect(await src.objects()).toEqual([]);
    const out = await importFromSource(src, ['Pets'], [], schema, vdb);
    const names = (await src.run.query('SELECT name FROM sqlite_master')).rows.map(r => r[0]);
    await src.close();
    expect(names).toEqual(['Pets']);
    expect(out.tables[0]).toEqual({ table: 'Pets', rows: 1 });
    expect((await schema.get('Pets'))!.fields.map(f => f.type)).toEqual(['autonumber', 'memo', 'datetime', 'yesno']);   // a TEXT column is a Memo
    expect(await rowsOf('Pets')).toEqual([[1, 'Rex', '2020-05-06', 1]]);
  });
  it('rejects a file that is not a database', async () => {
    const p = path.join(dir, 'x.db');
    fs.writeFileSync(p, 'this is not a sqlite database at all, just text');
    await expect(SourceDb.open(api, p)).rejects.toBeTruthy();
  });
});

describe('export', () => {
  it('writes a table and a result as CSV with Yes/No and dates', async () => {
    await schema.create({ name: 'E', fields: [{ ...newField('n', 'text'), size: 20 }, newField('d', 'datetime'), newField('ok', 'yesno')], indexes: [] });
    await vdb.execute("INSERT INTO E VALUES ('a,b', '2000-01-31 13:45:00', 1), (NULL, '2001-02-03', 0)");
    expect(await tableToText(vdb, 'E', DEFAULT_EXPORT)).toBe('n,d,ok\r\n"a,b",2000-01-31 13:45:00,Yes\r\n,2001-02-03,No\r\n');
    expect(await tableToText(vdb, 'E', { ...DEFAULT_EXPORT, delimiter: ';', fieldNames: false, dateFormat: 'dmy', newline: '\n' })).toBe('a,b;31.01.2000 13:45:00;Yes\n;03.02.2001;No\n');
    const back = parseDelimited(await tableToText(vdb, 'E', DEFAULT_EXPORT));
    expect(back[1]).toEqual(['a,b', '2000-01-31 13:45:00', 'Yes']);
    expect(resultToText({ columns: ['x'], types: [''], rows: [[1], [null]] }, DEFAULT_EXPORT)).toBe('x\r\n1\r\n\r\n');
  });
  it('exports a plain SQLite file without vdb tables, with views for select queries', async () => {
    await schema.create({ name: 'Cust', indexes: [{ name: 'PrimaryKey', primary: true, unique: true, fields: [{ name: 'ID' }] }, { name: 'City', fields: [{ name: 'City' }] }], fields: [newField('ID', 'autonumber'), { ...newField('City', 'text'), size: 20 }] });
    await vdb.execute("INSERT INTO Cust (City) VALUES ('Oslo'), ('Rome')");
    await queries.save({ name: 'Oslo Only', sql: 'SELECT * FROM Cust WHERE City = "Oslo"' });
    await queries.save({ name: 'Wipe', sql: 'DELETE FROM Cust' });
    const dest = path.join(dir, 'out.sqlite');
    const r = await exportSqlite(vdb, api, dest);
    expect(r).toMatchObject({ tables: 1, views: 1, rows: 2 });
    const raw = new NodeSqliteDb();
    const id = await raw.dbOpen(dest);
    const master = (await raw.dbQuery(id, "SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name", [])).rows;
    expect(master.filter(m => String(m[1]).startsWith('vdb_'))).toEqual([]);
    expect(master).toContainEqual(['view', 'Oslo Only']);
    expect(master).toContainEqual(['table', 'Cust']);
    expect((await raw.dbQuery(id, 'SELECT * FROM "Oslo Only"', [])).rows).toEqual([[1, 'Oslo']]);
    expect((await raw.dbQuery(id, 'SELECT count(*) FROM Cust', [])).rows).toEqual([[2]]);
    await raw.dbClose(id);
    // exporting again over the same file replaces it
    expect(await exportSqlite(vdb, api, dest)).toMatchObject({ tables: 1, rows: 2 });
  });
});
