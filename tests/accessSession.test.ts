import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { vdbApiOver } from '../src/backend/vdbApi';
import { VdbFile } from '../src/db/vdbFile';
import { runVba } from './support/runVba';
import { NodeSqliteDb } from './support/nodeSqliteDb';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-session-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const run = (_program: NodeSqliteDb, dbPath: string, code: string) => runVba(dbPath, code).then(r => r.out);

it('a module writes to and reads from the open .vdb through CurrentDb', async () => {
  const dbPath = path.join(dir, 'Pets.vdb');
  const designer = new NodeSqliteDb();
  const vdb = await VdbFile.open(vdbApiOver(designer), dbPath);
  await vdb.execute('CREATE TABLE Pets (ID INTEGER PRIMARY KEY, Name TEXT, Age INTEGER)');

  const program = new NodeSqliteDb();
  const out = await run(program, dbPath, [
    'Sub Main()',
    '  Dim db As Object, rs As Object',
    '  Set db = CurrentDb',
    '  db.Execute "INSERT INTO Pets (Name, Age) VALUES (\'Rex\', 5)"',
    '  CurrentDb.Execute "INSERT INTO Pets (Name, Age) VALUES (\'Tom\', 7)"',
    '  Set rs = db.OpenRecordset("SELECT Name, Age FROM Pets ORDER BY ID")',
    '  Do Until rs.EOF',
    '    Debug.Print rs!Name; rs("Age")',
    '    rs.MoveNext',
    '  Loop',
    '  Debug.Print CurrentDb.Name',
    'End Sub',
  ].join('\n'));
  expect(out).toBe(`Rex 5 \nTom 7 \n${dbPath}\n`);

  // the designer's own connection still sees the rows and survives the end of the run
  const r = await vdb.query('SELECT COUNT(*) FROM Pets');
  expect(r.rows[0][0]).toBe(2);
  expect(await vdb.tables()).toEqual(['Pets']);
  await vdb.close();
});

it('stores modules as objects of the .vdb', async () => {
  const api = vdbApiOver(new NodeSqliteDb());
  const dbPath = path.join(dir, 'Objects.vdb');
  let vdb = await VdbFile.open(api, dbPath);
  await vdb.saveObject('module', 'Module1', 'Sub Main()\nEnd Sub\n');
  await vdb.saveObject('module', 'Utils', "' helpers\n");
  await vdb.saveObject('module', 'module1', 'Sub Main()\n  Debug.Print 1\nEnd Sub\n');   // names compare without case
  await vdb.close();

  vdb = await VdbFile.open(api, dbPath);
  const mods = await vdb.objects('module');
  expect(mods.map(m => m.name)).toEqual(['Module1', 'Utils']);
  expect(mods[0].data).toContain('Debug.Print 1');
  await vdb.renameObject('module', 'Utils', 'Helpers');
  await vdb.deleteObject('module', 'Module1');
  expect((await vdb.objects('module')).map(m => m.name)).toEqual(['Helpers']);
  await expect(vdb.saveObject('module', 'Bad.Name', '')).rejects.toThrow(/not a valid name/);
  expect(await vdb.tables()).toEqual([]);   // the system tables are hidden
  await vdb.close();
});
