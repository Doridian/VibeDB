import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { DbValue } from '../src/backend/vdbApi';
import { vdbApiOver } from '../src/backend/vdbApi';
import { VdbFile } from '../src/db/vdbFile';
import { SchemaStore } from '../src/schema/schemaStore';
import { RelationshipStore } from '../src/schema/relationships';
import { QueryStore } from '../src/query/queryStore';
import { runQuery, type RunUi } from '../src/query/queryRunner';
import { createVibeTraders } from '../src/demo/vibeTraders';
import { NodeSqliteDb } from './support/nodeSqliteDb';
import { runVba } from './support/runVba';

let dir: string, dbPath: string, vdb: VdbFile, schema: SchemaStore, queries: QueryStore;
const count = async (t: string) => (await vdb.query(`SELECT COUNT(*) FROM [${t}]`)).rows[0][0];

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-demo-'));
  dbPath = path.join(dir, 'Vibe Traders.vdb');
  vdb = await VdbFile.open(vdbApiOver(new NodeSqliteDb()), dbPath);
  await createVibeTraders(vdb);
  schema = new SchemaStore(vdb);
  queries = new QueryStore(vdb, schema);
}, 60000);
afterAll(async () => { await vdb.close(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('Vibe Traders', () => {
  it('has the expected tables and row counts', async () => {
    expect(await vdb.tables()).toEqual(['Categories', 'Customers', 'Employees', 'Order Details', 'Orders', 'Products', 'Shippers', 'Suppliers']);
    expect(await count('Categories')).toBe(8);
    expect(await count('Suppliers')).toBe(15);
    expect(await count('Products')).toBeGreaterThanOrEqual(65);
    expect(await count('Customers')).toBe(90);
    expect(await count('Employees')).toBe(9);
    expect(await count('Shippers')).toBe(3);
    expect(await count('Orders')).toBe(800);
    expect(await count('Order Details')).toBeGreaterThan(1600);
    const range = (await vdb.query('SELECT MIN(OrderDate), MAX(OrderDate) FROM Orders')).rows[0];
    expect(String(range[0]).slice(0, 4)).toBe('2024');
    expect(String(range[1]).slice(0, 4)).toBe('2026');
    expect((await schema.get('Order Details'))!.fields.find(f => f.name === 'Discount')!.validationRule).toBe('>=0 And <=1');
  });

  it('enforces its relationships', async () => {
    const rels = await new RelationshipStore(vdb, schema).list();
    expect(rels).toHaveLength(8);
    expect(rels.every(r => r.enforce)).toBe(true);
    await expect(vdb.execute('INSERT INTO Orders (CustomerID, EmployeeID, ShipVia) VALUES (?, 3, 1)', ['NOPE1'])).rejects.toThrow();
    await expect(vdb.execute('DELETE FROM Categories WHERE CategoryID = 1')).rejects.toThrow();   // still has products
    expect((await new RelationshipStore(vdb, schema).layout()).tables).toHaveLength(8);
  });

  it('keeps its validation rules in the file', async () => {
    await expect(vdb.execute('UPDATE [Order Details] SET Discount = 7')).rejects.toThrow(/CHECK constraint failed: vdbf\.Discount/);
    await expect(vdb.execute('UPDATE [Products] SET UnitPrice = -1 WHERE ProductID = 1')).rejects.toThrow(/CHECK constraint/);
    await expect(vdb.execute("UPDATE Orders SET RequiredDate = '2000-01-01' WHERE OrderID = 1")).rejects.toThrow(/CHECK constraint failed: vdbt\.rule/);
  });

  it('is deterministic', async () => {
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-demo2-'));
    const v2 = await VdbFile.open(vdbApiOver(new NodeSqliteDb()), path.join(dir2, 'b.vdb'));
    await createVibeTraders(v2);
    const q = 'SELECT SUM(Freight), MAX(CustomerID) FROM Orders';
    expect((await v2.query(q)).rows).toEqual((await vdb.query(q)).rows);
    await v2.close();
    fs.rmSync(dir2, { recursive: true, force: true });
  });

  it('saved queries check and run', async () => {
    const names = await queries.names();
    expect(names).toHaveLength(11);
    for (const name of names) {
      const q = (await queries.get(name))!;
      expect(await queries.check(q.sql), name).toBeNull();
      if (/^(UPDATE|DELETE|INSERT)/i.test(q.sql)) continue;
      let rows: DbValue[][] = [];
      const ui: RunUi = {
        askParameter: async () => 'USA',
        confirm: async () => true,
        showResults: async (_t, sql, params) => { rows = (await vdb.query(sql, params)).rows; },
      };
      expect(await runQuery({ vdb, schema, queries }, q.sql, name, ui), name).toBe('shown');
      expect(rows.length, name).toBeGreaterThan(0);
      if (name === 'Ten Most Expensive Products') expect(rows).toHaveLength(10);
      if (name === 'Customers by Country') expect(rows.every(r => r[4] === 'USA')).toBe(true);
    }
    const ui: RunUi = { askParameter: async () => null, confirm: async () => true, showResults: async () => {} };
    const slow = 'SELECT COUNT(*) FROM Products WHERE UnitsInStock > 100 AND UnitsOnOrder = 0 AND Discontinued = 0';
    expect((await vdb.query(slow)).rows[0][0]).toBeGreaterThan(0);
    expect(await runQuery({ vdb, schema, queries }, (await queries.get('Discontinue Slow Products'))!.sql, 'x', ui)).toBe('done');
    expect((await vdb.query(slow)).rows[0][0]).toBe(0);
  });

  it('runs the utility module', async () => {
    const code = (await vdb.getObject('module', 'Utility Functions'))!.data;
    const { out, errors } = await runVba(dbPath, code);
    expect(errors).toEqual([]);
    expect(out).toContain('Top customers by sales');
    expect(out).toContain('VT-00042');
    const before = (await vdb.query('SELECT SUM(UnitPrice) FROM Products')).rows[0][0] as number;
    const r = await runVba(dbPath, code + '\nSub Go()\n  RaisePrices 10\nEnd Sub\n', { proc: 'Go' });
    expect(r.errors).toEqual([]);
    expect((await vdb.query('SELECT SUM(UnitPrice) FROM Products')).rows[0][0] as number).toBeGreaterThan(before * 1.05);
  });
});
