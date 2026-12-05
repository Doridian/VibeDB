import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { vdbApiOver } from '../src/backend/vdbApi';
import { VdbFile } from '../src/db/vdbFile';
import { SchemaStore } from '../src/schema/schemaStore';
import { newField } from '../src/schema/types';
import { NodeSqliteDb } from './support/nodeSqliteDb';
import { runVba } from './support/runVba';

let dir: string, dbPath: string, vdb: VdbFile;
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-schemavba-'));
  dbPath = path.join(dir, 'Shop.vdb');
  vdb = await VdbFile.open(vdbApiOver(new NodeSqliteDb()), dbPath);
  await new SchemaStore(vdb).create({
    name: 'Items',
    fields: [
      newField('ID', 'autonumber'), { ...newField('Name'), size: 10, required: true }, newField('Price', 'currency'),
      newField('InStock', 'yesno'), newField('Added', 'datetime'), { ...newField('Qty', 'number'), numberSize: 'integer' },
    ],
    indexes: [{ name: 'PrimaryKey', primary: true, fields: [{ name: 'ID' }] }],
  });
});
afterEach(async () => { await vdb.close(); fs.rmSync(dir, { recursive: true, force: true }); });

it('a program sees the designed data types through DAO', async () => {
  const { out, errors } = await runVba(dbPath, [
    'Sub Main()',
    '  Dim rs As Object',
    '  Set rs = CurrentDb.OpenRecordset("Items")',
    '  rs.AddNew',
    '  rs!Name = "Widget": rs!Price = 9.99: rs!InStock = True: rs!Added = #2026-12-05#: rs!Qty = 3',
    '  rs.Update',
    '  rs.MoveFirst',
    '  Debug.Print rs!ID; TypeName(rs!Price.Value); TypeName(rs!InStock.Value); rs!InStock; TypeName(rs!Added.Value); Year(rs!Added); rs!Qty',
    'End Sub',
  ].join('\n'));
  expect(errors).toEqual([]);
  // VibeBasic returns a Currency column's value as a Double (docs/UPSTREAM.md #6)
  expect(out).toBe(' 1 DoubleBooleanTrueDate 2026  3 \n');
});

it('the database refuses what the design forbids, as a trappable error', async () => {
  const { out, errors } = await runVba(dbPath, [
    'Sub Main()',
    '  On Error Resume Next',
    '  CurrentDb.Execute "INSERT INTO Items (Name) VALUES (\'This name is far too long\')"',
    '  Debug.Print Err.Number',
    '  Err.Clear',
    '  CurrentDb.Execute "INSERT INTO Items (Price) VALUES (1)"',
    '  Debug.Print Err.Number',
    'End Sub',
  ].join('\n'));
  expect(errors).toEqual([]);
  expect(out).toBe(' 3317 \n 3314 \n');
});

it('a rule violation through CurrentDb is a trappable error 3317', async () => {
  const store = new SchemaStore(vdb);
  const t = (await store.get('Items'))!;
  await store.alter('Items', { ...t, fields: t.fields.map(f => (f.name === 'Qty' ? { ...f, validationRule: '>=0 And <=100' } : f)) });
  const { out, errors } = await runVba(dbPath, [
    'Sub Main()',
    '  On Error Resume Next',
    '  CurrentDb.Execute "INSERT INTO Items (Name, Qty) VALUES (\'A\', 500)"',
    '  Debug.Print Err.Number; InStr(Err.Description, "CHECK constraint failed") > 0',
    'End Sub',
  ].join('\n'));
  expect(errors).toEqual([]);
  expect(out).toBe(' 3317 True\n');
});
