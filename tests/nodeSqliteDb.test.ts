import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { NodeSqliteDb } from './support/nodeSqliteDb';
import { defineDbSuite, rejects } from './support/dbSuite';

defineDbSuite('NodeSqliteDb', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nodesqlite-'));
  const db = new NodeSqliteDb();
  return { db, path: n => path.join(dir, n), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}, { exactTypes: true });

let dir: string;
let db: NodeSqliteDb;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nodesqlite-')); db = new NodeSqliteDb(); });
afterEach(async () => { await db.dbReset(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('NodeSqliteDb (file system specifics)', () => {
  it('open: directory, missing folder, non-database file, files are created', async () => {
    expect(await rejects(db.dbOpen(dir))).toMatch(/^3044\|/);
    expect(await rejects(db.dbOpen(path.join(dir, 'no/such/x.db')))).toMatch(/^3044\|/);
    fs.writeFileSync(path.join(dir, 'junk.db'), 'this is certainly not a sqlite database file, no way');
    expect(await rejects(db.dbOpen(path.join(dir, 'junk.db')))).toMatch(/^3343\|/);
    expect(fs.existsSync(path.join(dir, 'x.db'))).toBe(false);
    await db.dbOpen(path.join(dir, 'x.db'));
    expect(fs.existsSync(path.join(dir, 'x.db'))).toBe(true);
  });
});
