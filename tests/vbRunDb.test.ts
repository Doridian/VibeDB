import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DbSession } from '@vb/run/data/dbSession';
import { DatabaseObject } from '@vb/run/data/dbObjects';
import { NodeSqliteDb } from './support/nodeSqliteDb';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vbrundb-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

it('VibeBasic DatabaseObject runs on NodeSqliteDb', async () => {
  const api = new NodeSqliteDb();
  const session = new DbSession(api);
  const file = path.join(dir, 'vb.db');
  const dbo = new DatabaseObject(await session.connect(file), file);
  await dbo.callMethod('Execute', ['CREATE TABLE Pets (ID INTEGER PRIMARY KEY, Name TEXT, Age INTEGER)']);
  await dbo.callMethod('Execute', ["INSERT INTO Pets (Name, Age) VALUES ('Rex', 5)"]);
  await dbo.callMethod('Execute', ["INSERT INTO Pets (Name, Age) VALUES ('Tom', 7)"]);
  expect(dbo.getMember('RecordsAffected', [])).toBe(1);

  const rs = await dbo.callMethod('OpenRecordset', ['SELECT Name, Age FROM Pets ORDER BY ID']) as any;
  const field = (n: string) => rs.getMember('Fields', [n]).getMember('Value', []);
  expect(field('Name')).toBe('Rex');
  expect(field('Age')).toBe(5);
  await rs.callMethod('MoveNext', []);
  expect(field('Name')).toBe('Tom');
  await api.dbReset();
});
