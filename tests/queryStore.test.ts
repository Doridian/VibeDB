import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import initSqlJs from 'sql.js';
import type { DatabaseApi } from '@vb/backend/backend';
import { vdbApiOver, type DbValue } from '../src/backend/vdbApi';
import { VdbFile } from '../src/db/vdbFile';
import { SchemaStore } from '../src/schema/schemaStore';
import { QueryStore } from '../src/query/queryStore';
import { runQuery, type RunUi } from '../src/query/queryRunner';
import { newField } from '../src/schema/types';
import { renameFieldInObjects, renameTableInObjects } from '../src/schema/nameAutoCorrect';
import { SqlJsDb, SqlJsStore } from '../src/dev/sqljsDb';
import { NodeSqliteDb } from './support/nodeSqliteDb';

const SQL = await initSqlJs();
let n = 0, dir: string, vdb: VdbFile, schema: SchemaStore, queries: QueryStore;
const BACKENDS: [string, () => { api: DatabaseApi; path: string }][] = [
  ['node:sqlite', () => ({ api: new NodeSqliteDb(), path: path.join(dir, 'Q.vdb') })],
  ['sql.js', () => ({ api: new SqlJsDb(new SqlJsStore(SQL, false)), path: `/dev/q${++n}/Q.vdb` })],
];

/** A RunUi that answers from lists and records what it was shown. */
function ui(answers: { params?: string[]; confirm?: boolean[] } = {}) {
  const asked: string[] = [], confirms: string[] = [];
  let results: { title: string; rows: DbValue[][]; columns: string[] } | null = null;
  const u: RunUi = {
    askParameter: async name => { asked.push(name); return answers.params?.shift() ?? null; },
    confirm: async m => { confirms.push(m); return answers.confirm?.shift() ?? true; },
    showResults: async (title, sql, params) => {
      const r = await vdb.query(sql, params);
      results = { title, rows: r.rows, columns: r.columns };
    },
  };
  return { u, asked, confirms, get results() { return results!; } };
}
const run = (jet: string, x: ReturnType<typeof ui>) => runQuery({ vdb, schema, queries }, jet, 'Query1', x.u);

describe.each(BACKENDS)('queries on %s', (_name, make) => {
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-q-'));
    const b = make();
    vdb = await VdbFile.open(vdbApiOver(b.api), b.path);
    schema = new SchemaStore(vdb);
    queries = new QueryStore(vdb, schema);
    await schema.create({
      name: 'Orders', indexes: [{ name: 'PrimaryKey', primary: true, fields: [{ name: 'ID' }] }],
      fields: [newField('ID', 'autonumber'), newField('Customer'), newField('Region'), newField('Amount', 'currency'), newField('Placed', 'datetime')],
    });
    const rows: [string, string, number, string][] = [['Ada', 'East', 10, '2026-01-05'], ['Ada', 'West', 5, '2026-02-01'], ['Bob', 'East', 7, '2026-02-03'], ['Cy', 'West', 100, '2026-03-01']];
    for (const r of rows) await vdb.execute('INSERT INTO Orders (Customer, Region, Amount, Placed) VALUES (?, ?, ?, ?)', r);
  });
  afterEach(async () => {
    await vdb.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('runs a select with parameters asked once each', async () => {
    const x = ui({ params: ['east', '2026-01-31'] });
    await run('SELECT Customer, Amount FROM Orders WHERE Region Like [Which region?] AND Placed > [After] ORDER BY Customer', x);
    expect(x.asked).toEqual(['Which region?', 'After']);
    expect(x.results.rows).toEqual([['Bob', 7]]);
    expect(await run('SELECT * FROM Orders WHERE Region = [R]', ui())).toBe('cancelled');
  });

  it('saves select queries as views that programs and other queries can read', async () => {
    await queries.save({ name: 'BigOrders', sql: 'SELECT Customer, Amount FROM Orders WHERE Amount >= 10' });
    expect((await vdb.query('SELECT Customer FROM BigOrders ORDER BY 1')).rows).toEqual([['Ada'], ['Cy']]);
    expect((await queries.fields('BigOrders')).map(f => f.name)).toEqual(['Customer', 'Amount']);
    const x = ui();
    await run('SELECT Count(*) AS N FROM BigOrders', x);
    expect(x.results.rows).toEqual([[2]]);
    // a parameter query is saved without a view
    await queries.save({ name: 'ByRegion', sql: 'SELECT * FROM Orders WHERE Region = [Region?]' });
    expect((await vdb.query("SELECT COUNT(*) FROM sqlite_master WHERE type = 'view' AND name = 'ByRegion'")).rows[0][0]).toBe(0);
    // renames follow: the table, then the query
    await schema.rename('Orders', 'Sales');
    await queries.renameReferences('Orders', 'Sales');
    expect((await queries.get('BigOrders'))!.sql).toBe('SELECT Customer, Amount FROM Sales WHERE Amount >= 10');
    await queries.rename('BigOrders', 'Big');
    expect((await vdb.query('SELECT COUNT(*) FROM Big')).rows[0][0]).toBe(2);
    expect(await queries.names()).toEqual(['Big', 'ByRegion']);
    await queries.remove('Big');
    expect((await vdb.query("SELECT COUNT(*) FROM sqlite_master WHERE type = 'view'")).rows[0][0]).toBe(0);
    expect(await queries.check('SELECT * FROM Nowhere')).toMatch(/cannot find the input table or query 'Nowhere'/);
    expect(await queries.check('SELECT FROM')).toMatch(/Syntax error/);
  });

  it('Name AutoCorrect: a renamed field follows into queries, forms and reports', async () => {
    await queries.save({ name: 'BigOrders', sql: 'SELECT Orders.Customer, Amount FROM Orders WHERE Amount >= 10 ORDER BY Customer' });
    await queries.save({ name: 'Other', sql: 'SELECT Amount FROM Elsewhere' });
    await vdb.saveObject('form', 'F', JSON.stringify({
      props: { RecordSource: 'Orders', Filter: 'Amount > 5 And Region = "Amount"', OrderBy: 'Amount' }, controls: [
        { props: { ControlSource: 'Amount' } }, { props: { ControlSource: '=[Amount] * 2' } }, { props: { ControlSource: 'Region' } },
        { props: { RowSource: 'SELECT Amount FROM Orders', RowSourceType: 'Table/Query' } }],
    }));
    await vdb.saveObject('form', 'Unrelated', JSON.stringify({ props: { RecordSource: 'Elsewhere' }, controls: [{ props: { ControlSource: 'Amount' } }] }));
    await vdb.saveObject('report', 'R', JSON.stringify({ props: { RecordSource: 'BigOrders' }, groups: [{ controlSource: 'Amount' }], controls: [{ props: { ControlSource: 'Amount' } }] }));
    await queries.renameFieldReferences('Orders', 'Amount', 'Total');
    const o = await renameFieldInObjects(vdb, 'Orders', 'Amount', 'Total');
    expect(o).toEqual({ forms: ['F'], reports: ['R'] });
    expect((await queries.get('BigOrders'))!.sql).toBe('SELECT Orders.Customer, Total FROM Orders WHERE Total >= 10 ORDER BY Customer');
    expect((await queries.get('Other'))!.sql).toBe('SELECT Amount FROM Elsewhere');
    const f = JSON.parse((await vdb.getObject('form', 'F'))!.data);
    expect(f.props).toMatchObject({ Filter: 'Total > 5 And Region = "Amount"', OrderBy: 'Total' });
    expect(f.controls.map((c: { props: Record<string, string> }) => c.props.ControlSource ?? c.props.RowSource)).toEqual(['Total', '=[Total] * 2', 'Region', 'SELECT Total FROM Orders']);
    expect(JSON.parse((await vdb.getObject('form', 'Unrelated'))!.data).controls[0].props.ControlSource).toBe('Amount');
    const r = JSON.parse((await vdb.getObject('report', 'R'))!.data);
    expect(r.groups[0].controlSource).toBe('Total');
    expect(r.controls[0].props.ControlSource).toBe('Total');
    // a renamed table too
    const t = await renameTableInObjects(vdb, 'Orders', 'Sales');
    expect(t.forms).toEqual(['F']);
    expect(JSON.parse((await vdb.getObject('form', 'F'))!.data).props.RecordSource).toBe('Sales');
  });

  it('runs action queries after confirming, and rolls back on No', async () => {
    let x = ui({ confirm: [false] });
    expect(await run('UPDATE Orders SET Amount = Amount * 2 WHERE Region = "East"', x)).toBe('cancelled');
    expect(x.confirms[0]).toMatch(/update 2 rows/);
    expect((await vdb.query('SELECT SUM(Amount) FROM Orders')).rows[0][0]).toBe(122);
    expect(await run('UPDATE Orders SET Amount = Amount * 2 WHERE Region = "East"', ui())).toBe('done');
    expect((await vdb.query('SELECT SUM(Amount) FROM Orders')).rows[0][0]).toBe(139);
    x = ui();
    await run('SELECT Customer, Sum(Amount) AS Total INTO Totals FROM Orders GROUP BY Customer', x);
    expect(x.confirms[0]).toMatch(/paste 3 rows into a new table/);
    expect((await vdb.query('SELECT Customer, Total FROM Totals ORDER BY 1')).rows).toEqual([['Ada', 25], ['Bob', 14], ['Cy', 100]]);
    x = ui();
    await run('SELECT Customer INTO Totals FROM Orders', x);   // replaces the table
    expect(x.confirms[0]).toMatch(/existing table 'Totals' will be deleted/);
    await run('INSERT INTO Totals (Customer) SELECT "Dee"', ui());
    await run('DELETE * FROM Orders WHERE Customer = "Ada"', x = ui());
    expect(x.confirms[0]).toMatch(/delete 2 rows/);
    expect((await vdb.query('SELECT COUNT(*) FROM Orders')).rows[0][0]).toBe(2);
  });

  it('runs crosstabs', async () => {
    const x = ui();
    await run('TRANSFORM Sum(Amount) SELECT Customer FROM Orders GROUP BY Customer PIVOT Region', x);
    expect(x.results.columns).toEqual(['Customer', 'East', 'West']);
    expect(x.results.rows).toEqual([['Ada', 10, 5], ['Bob', 7, null], ['Cy', null, 100]]);
    const y = ui();
    await run('TRANSFORM Count(*) SELECT Region FROM Orders GROUP BY Region PIVOT Format(Placed, "yyyy-mm") IN ("2026-01", "2026-02")', y);
    expect(y.results.rows).toEqual([['East', 1, 1], ['West', 0, 1]]);
  });
});
