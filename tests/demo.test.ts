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
import { DatasheetData } from '../src/datasheet/datasheetData';
import { displayText } from '../src/schema/fieldValues';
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

  it('shows query results with the formats of their fields', async () => {
    const shown = async (name: string) => {
      let d!: DatasheetData;
      const ui: RunUi = {
        askParameter: async () => null, confirm: async () => true,
        showResults: async (title, sql, params, columns) => { d = await DatasheetData.open(vdb, schema, '', { title, sql, params, columns }); },
      };
      await runQuery({ vdb, schema, queries }, (await queries.get(name))!.sql, name, ui);
      await d.load(0, 40);
      const cell = (col: string) => {
        const i = d.fields.findIndex(f => f.name === col);
        const r = Array.from({ length: 40 }, (_, k) => d.row(k)).find(x => x && x[i] !== null);
        return r ? displayText(d.fields[i], r[i]) : '';
      };
      return { d, cell };
    };
    const cat = await shown('Sales by Category');
    expect(cat.cell('CategorySales')).toMatch(/^\$[\d,]+\.\d\d$/);
    const ext = await shown('Order Details Extended');
    expect(ext.cell('ExtendedPrice')).toMatch(/^\$[\d,]+\.\d\d$/);
    expect(ext.cell('UnitPrice')).toMatch(/^\$[\d,]+\.\d\d$/);
    expect(ext.cell('Discount')).toMatch(/^\d+(\.\d+)?%$/);   // the field's Percent format, through the saved query
    expect(ext.d.fields.find(f => f.name === 'UnitPrice')!.caption).toBe('Unit Price');
    const inv = await shown('Invoices');
    expect(inv.cell('ExtendedPrice')).toMatch(/^\$/);
    expect(inv.cell('Freight')).toMatch(/^\$/);
    expect(inv.cell('OrderDate')).toMatch(/\d{4}/);
    expect(inv.d.fields.find(f => f.name === 'Customer')!.caption).toBeUndefined();   // aliased: no caption
    const xt = await shown('Quarterly Orders by Product');
    expect(xt.cell('Qtr 1')).toMatch(/^\$/);
  });

  it('compares text without regard to case, as the classic engine does', async () => {
    const run = async (jet: string) => (await vdb.query((await queries.prepare(jet)).translation.sql)).rows;
    const exact = Number((await run("SELECT COUNT(*) FROM Customers WHERE Country = 'USA'"))[0][0]);
    expect(exact).toBeGreaterThan(0);
    expect((await run("SELECT COUNT(*) FROM Customers WHERE Country = 'usa'"))[0][0]).toBe(exact);
    expect((await run("SELECT COUNT(*) FROM Customers WHERE Country IN ('usa', 'canada')"))[0][0]).toBeGreaterThanOrEqual(exact);
    expect((await run("SELECT COUNT(*) FROM Customers WHERE Country BETWEEN 'usa' AND 'usb'"))[0][0]).toBe(exact);
    const groups = await run('SELECT Country, COUNT(*) FROM Customers GROUP BY Country ORDER BY Country');
    expect(groups.map(r => r[0])).toEqual([...groups.map(r => String(r[0]))].sort((a, b) => a.localeCompare(b, 'en')));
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
