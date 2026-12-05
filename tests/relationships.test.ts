import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import initSqlJs from 'sql.js';
import type { DatabaseApi } from '@vb/backend/backend';
import { vdbApiOver } from '../src/backend/vdbApi';
import { VdbFile } from '../src/db/vdbFile';
import { SchemaStore } from '../src/schema/schemaStore';
import { RelationshipStore } from '../src/schema/relationships';
import type { Relationship } from '../src/schema/relationshipTypes';
import { newField, type TableDef } from '../src/schema/types';
import { SqlJsDb, SqlJsStore } from '../src/dev/sqljsDb';
import { NodeSqliteDb } from './support/nodeSqliteDb';

const SQL = await initSqlJs();
let n = 0, dir: string, vdb: VdbFile, schema: SchemaStore, rels: RelationshipStore;
const BACKENDS: [string, () => { api: DatabaseApi; path: string }][] = [
  ['node:sqlite', () => ({ api: new NodeSqliteDb(), path: path.join(dir, 'R.vdb') })],
  ['sql.js', () => ({ api: new SqlJsDb(new SqlJsStore(SQL, false)), path: `/dev/r${++n}/R.vdb` })],
];
const errNo = async (p: Promise<unknown>): Promise<number> => {
  try { await p; } catch (e) { return Number(/^(-?\d+)\|/.exec((e as Error).message)?.[1] ?? 0); }
  return -1;
};
const keyed = (name: string, ...more: TableDef['fields']): TableDef => ({
  name, fields: [newField('ID', 'autonumber'), ...more], indexes: [{ name: 'PrimaryKey', primary: true, fields: [{ name: 'ID' }] }],
});
const rel = (o: Partial<Relationship> = {}): Relationship => ({
  name: 'CustomersOrders', table: 'Customers', foreignTable: 'Orders', fields: [{ field: 'ID', foreignField: 'CustomerID' }],
  enforce: true, cascadeUpdate: false, cascadeDelete: false, joinType: 1, ...o,
});

describe.each(BACKENDS)('relationships on %s', (_name, make) => {
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-rel-'));
    const b = make();
    vdb = await VdbFile.open(vdbApiOver(b.api), b.path);
    schema = new SchemaStore(vdb);
    rels = new RelationshipStore(vdb, schema);
    await schema.create(keyed('Customers', newField('Name')));
    await schema.create(keyed('Orders', newField('CustomerID', 'number'), newField('Item')));
    await vdb.execute("INSERT INTO Customers (Name) VALUES ('Ada'), ('Bob')");
    await vdb.execute("INSERT INTO Orders (CustomerID, Item) VALUES (1, 'Tea'), (1, 'Cake'), (2, 'Pie')");
  });
  afterEach(async () => {
    await vdb.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('a table related to itself is a foreign key on the real table', async () => {
    await schema.create({ name: 'Staff', fields: [newField('ID', 'autonumber'), newField('Name'), newField('BossID', 'number')], indexes: [{ name: 'PrimaryKey', primary: true, fields: [{ name: 'ID' }] }] });
    await vdb.execute("INSERT INTO Staff (Name, BossID) VALUES ('Ada', NULL)");
    const r = rel({ name: 'Boss', table: 'Staff', foreignTable: 'Staff', fields: [{ field: 'ID', foreignField: 'BossID' }], cascadeDelete: true });
    await rels.save(r);
    expect((await rels.list()).find(x => x.name === 'Boss')).toMatchObject({ table: 'Staff', foreignTable: 'Staff', enforce: true });
    await vdb.execute("INSERT INTO Staff (Name, BossID) VALUES ('Bob', 1)");
    expect(await errNo(vdb.execute("INSERT INTO Staff (Name, BossID) VALUES ('Eve', 99)"))).not.toBe(-1);
    await vdb.execute('DELETE FROM Staff WHERE ID = 1');
    expect((await vdb.query('SELECT COUNT(*) FROM Staff')).rows[0][0]).toBe(0);
  });

  it('enforces referential integrity with a real foreign key, with cascades', async () => {
    expect(await rels.kind(rel())).toBe('one-to-many');
    expect(await rels.problems(rel())).toEqual([]);
    await rels.save(rel({ cascadeDelete: true }));
    expect(await rels.list()).toEqual([rel({ cascadeDelete: true })]);
    expect(await errNo(vdb.execute("INSERT INTO Orders (CustomerID, Item) VALUES (9, 'Stray')"))).toBeGreaterThan(0);
    await vdb.execute('DELETE FROM Customers WHERE ID = 1');
    expect((await vdb.query('SELECT Item FROM Orders')).rows).toEqual([['Pie']]);
    // the Orders table kept its design and data otherwise
    expect((await schema.get('Orders'))!.fields.map(f => f.name)).toEqual(['ID', 'CustomerID', 'Item']);

    // editing: cascade update instead, then removing the relationship drops the key
    await rels.save(rel({ cascadeUpdate: true }), 'CustomersOrders');
    await vdb.execute('UPDATE Customers SET ID = 20 WHERE ID = 2');
    expect((await vdb.query('SELECT CustomerID FROM Orders')).rows).toEqual([[20]]);
    await rels.remove('CustomersOrders');
    expect(await rels.list()).toEqual([]);
    await vdb.execute("INSERT INTO Orders (CustomerID, Item) VALUES (9, 'Stray')");
  });

  it('refuses what cannot be enforced, and keeps unenforced relationships as metadata', async () => {
    await vdb.execute("INSERT INTO Orders (CustomerID, Item) VALUES (7, 'Orphan')");
    expect((await rels.problems(rel())).join()).toMatch(/violates referential integrity/);
    expect(await errNo(rels.save(rel()))).toBe(3368);
    expect((await rels.problems(rel({ table: 'Orders', foreignTable: 'Customers', fields: [{ field: 'CustomerID', foreignField: 'ID' }] }))).join()).toMatch(/No unique index/);
    expect((await rels.problems(rel({ fields: [{ field: 'ID', foreignField: 'Item' }] }))).join()).toMatch(/different data types/);
    const loose = rel({ enforce: false, joinType: 2 });
    expect(await rels.problems(loose)).toEqual([]);
    await rels.save(loose);
    expect(await rels.list()).toEqual([loose]);
    expect(await rels.suggestName('Customers', 'Orders')).toBe('CustomersOrders1');
    expect((await rels.problems(rel({ name: 'Other', enforce: false }))).join()).toMatch(/already exists/);
  });

  it('shows foreign keys that SQL made, and refuses deleting related tables and fields', async () => {
    await vdb.execute('CREATE TABLE Notes (ID INTEGER PRIMARY KEY, Customer INT REFERENCES Customers ON DELETE CASCADE, Body TEXT)');
    expect(await rels.list()).toEqual([rel({ name: 'CustomersNotes', foreignTable: 'Notes', fields: [{ field: 'ID', foreignField: 'Customer' }], cascadeDelete: true })]);
    await rels.save(rel({ enforce: false }));
    expect(await errNo(schema.drop('Customers'))).toBe(3303);
    expect(await errNo(schema.drop('Orders'))).toBe(3303);
    const orders = (await schema.get('Orders'))!;
    expect(await errNo(schema.alter('Orders', { ...orders, fields: orders.fields.filter(f => f.name !== 'CustomerID') }, { force: true }))).toBe(3303);
  });

  it('follows renamed tables and fields, also on the primary side of an enforced relationship', async () => {
    await rels.save(rel());
    await rels.save(rel({ name: 'Loose', fields: [{ field: 'Name', foreignField: 'Item' }], enforce: false }));
    await rels.saveLayout({ tables: [{ name: 'Customers', x: 1, y: 2, width: 100, height: 120 }] });
    await schema.rename('Customers', 'Clients');
    const c = (await schema.get('Clients'))!;
    // renaming the referenced key field: the child's foreign key follows
    await schema.alter('Clients', { ...c, fields: c.fields.map(f => ({ ...f, sourceName: f.name, name: f.name === 'ID' ? 'ClientID' : f.name === 'Name' ? 'FullName' : f.name })), indexes: [{ name: 'PrimaryKey', primary: true, fields: [{ name: 'ClientID' }] }] });
    const list = await rels.list();
    expect(list.map(r => [r.name, r.table, r.fields])).toEqual([
      ['CustomersOrders', 'Clients', [{ field: 'ClientID', foreignField: 'CustomerID' }]],
      ['Loose', 'Clients', [{ field: 'FullName', foreignField: 'Item' }]],
    ]);
    expect(await errNo(vdb.execute("INSERT INTO Orders (CustomerID, Item) VALUES (9, 'Stray')"))).toBeGreaterThan(0);
    expect((await rels.layout()).tables[0].name).toBe('Clients');
  });
});

it('programs going through CurrentDb are held to enforced relationships too', async () => {
  const { runVba } = await import('./support/runVba');
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-relvba-'));
  const dbPath = path.join(dir, 'Shop.vdb');
  const db = await VdbFile.open(vdbApiOver(new NodeSqliteDb()), dbPath);
  const s = new SchemaStore(db);
  await s.create(keyed('Customers', newField('Name')));
  await s.create(keyed('Orders', newField('CustomerID', 'number')));
  await new RelationshipStore(db, s).save(rel());
  const { out } = await runVba(dbPath, [
    'Sub Main()',
    '  On Error Resume Next',
    '  CurrentDb.Execute "INSERT INTO Orders (CustomerID) VALUES (42)"',
    '  Debug.Print Err.Number',
    'End Sub',
  ].join('\n'));
  expect(out).toBe(' 3201 \n');   // the connection enforces foreign keys from db_open on
  await db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
