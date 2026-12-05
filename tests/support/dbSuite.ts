// The DatabaseApi behaviour both in-process ports (NodeSqliteDb, SqlJsDb) must share (db.rs tests).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DatabaseApi, DbQueryResult, DbValue } from '@vb/backend/backend';

export interface DbHarness {
  db: DatabaseApi & { queryLimited(id: number, sql: string, params: DbValue[], maxRows: number, maxBytes: number): DbQueryResult };
  /** A database path for `name`, unique per test. */
  path(name: string): string;
  cleanup(): Promise<void> | void;
}

export const rejects = async (p: Promise<unknown>): Promise<string> => { try { await p; } catch (e) { return (e as Error).message; } throw new Error('did not reject'); };

/** `exactTypes`: the port reports declared types of expressions like db.rs (false: only of plain columns and `rowid AS x`). */
export function defineDbSuite(name: string, make: () => DbHarness | Promise<DbHarness>, opts: { exactTypes: boolean }): void {
  let h: DbHarness;
  let db: DbHarness['db'];
  const f = (n: string) => h.path(n);
  beforeEach(async () => { h = await make(); db = h.db; });
  afterEach(async () => { await db.dbReset(); await h.cleanup(); });

  describe(`${name} (shared DatabaseApi behaviour)`, () => {
    it('rows affected is zero for statements that change no rows', async () => {
      const id = await db.dbOpen(f('t.db'));
      await db.dbExecute(id, 'CREATE TABLE T (x)', []);
      expect((await db.dbExecute(id, 'INSERT INTO T VALUES (1), (2), (3)', [])).rowsAffected).toBe(3);
      expect((await db.dbExecute(id, 'CREATE TABLE U (y)', [])).rowsAffected).toBe(0);
      expect((await db.dbExecute(id, 'DROP TABLE U', [])).rowsAffected).toBe(0);
      expect((await db.dbExecute(id, 'INSERT INTO T VALUES (?)', [4])).rowsAffected).toBe(1);
      const r = await db.dbExecute(id, 'CREATE TABLE V (z DEFAULT ?)', [1]).then(x => x.rowsAffected, () => 0);
      expect(r).toBe(0);
    });

    it('create, insert, query, update, delete', async () => {
      const p = f('people.db');
      const id = await db.dbOpen(p);
      expect(id).toBe(1);
      await db.dbExecute(id, 'CREATE TABLE People (ID INTEGER PRIMARY KEY, Name TEXT NOT NULL UNIQUE, Age INTEGER, Born DATE)', []);
      expect(await db.dbExecute(id, 'INSERT INTO People (Name, Age) VALUES (?, ?)', ['Ann', 31])).toEqual({ rowsAffected: 1, lastInsertRowid: 1 });
      await db.dbExecute(id, 'INSERT INTO People (Name, Age, Born) VALUES (?, ?, ?)', ['Bob', 2.5, '2000-01-02']);

      const q = await db.dbQuery(id, 'SELECT rowid AS r, * FROM People ORDER BY ID', []);
      expect(q.columns).toEqual(['r', 'ID', 'Name', 'Age', 'Born']);
      expect(q.types).toEqual(['INTEGER', 'INTEGER', 'TEXT', 'INTEGER', 'DATE']);
      expect(q.rows).toEqual([[1, 1, 'Ann', 31, null], [2, 2, 'Bob', 2.5, '2000-01-02']]);
      if (opts.exactTypes) expect((await db.dbQuery(id, 'SELECT 1+1 AS e', [])).types).toEqual(['']);

      expect((await db.dbExecute(id, 'UPDATE People SET Age = ? WHERE rowid = ?', [32, 1])).rowsAffected).toBe(1);
      expect((await db.dbExecute(id, 'DELETE FROM People WHERE Name = ?', ['Bob'])).rowsAffected).toBe(1);
      expect((await db.dbQuery(id, 'SELECT Name, Age FROM People', [])).rows).toEqual([['Ann', 32]]);

      expect(await rejects(db.dbQuery(id, 'SELECT * FROM Nope', []))).toMatch(/^3078\|/);
      expect(await rejects(db.dbExecute(id, 'INSERT INTO People (Name) VALUES (?)', ['Ann']))).toMatch(/^3022\|/);
      expect(await rejects(db.dbExecute(id, 'INSERT INTO People (Age) VALUES (?)', [1]))).toMatch(/^3314\|/);
      expect(await rejects(db.dbQuery(id, 'SELEKT', []))).toMatch(/^3075\|/);
      expect(await rejects(db.dbQuery(id, 'SELECT nope FROM People', []))).toMatch(/^3061\|/);
      expect(await rejects(db.dbExecute(id, 'SELECT 1', [1]))).toBe('3065|Cannot execute a select query.');

      // the data is kept for the next connection
      await db.dbReset();
      expect(await rejects(db.dbQuery(id, 'SELECT 1', []))).toMatch(/^3420\|/);
      const id2 = await db.dbOpen(p);
      expect(id2).toBe(2);
      expect((await db.dbQuery(id2, 'SELECT count(*) FROM People', [])).rows).toEqual([[1]]);
      await db.dbClose(id2);
    });

    it('two connections to one path see each other', async () => {
      const a = await db.dbOpen(f('shared.db'));
      const b = await db.dbOpen(f('shared.db'));
      await db.dbExecute(a, 'CREATE TABLE T (x)', []);
      await db.dbExecute(a, 'INSERT INTO T VALUES (7)', []);
      expect((await db.dbQuery(b, 'SELECT x FROM T', [])).rows).toEqual([[7]]);
    });

    it('open: empty path and :memory:', async () => {
      expect(await rejects(db.dbOpen(''))).toMatch(/^3044\|/);
      const id = await db.dbOpen(':memory:');
      expect((await db.dbQuery(id, 'SELECT 1', [])).rows).toEqual([[1]]);
    });

    it('multi-statement execute without params reports the last statement and the last insert id', async () => {
      const id = await db.dbOpen(f('m.db'));
      const r = await db.dbExecute(id, 'CREATE TABLE T (x); INSERT INTO T VALUES (1); INSERT INTO T VALUES (2), (3)', []);
      expect(r).toEqual({ rowsAffected: 2, lastInsertRowid: 3 });
    });

    it('transactions nest and roll back', async () => {
      const id = await db.dbOpen(f('t.db'));
      await db.dbExecute(id, 'CREATE TABLE T (x INTEGER)', []);
      expect(await rejects(db.dbCommitTrans(id))).toBe('-2147168242|No transaction is active.');
      expect(await rejects(db.dbRollbackTrans(id))).toMatch(/^-2147168242\|/);
      expect(await db.dbBeginTrans(id)).toBe(1);
      await db.dbExecute(id, 'INSERT INTO T VALUES (1)', []);
      expect(await db.dbBeginTrans(id)).toBe(2);
      await db.dbExecute(id, 'INSERT INTO T VALUES (2)', []);
      expect(await db.dbRollbackTrans(id)).toBe(1);
      expect(await db.dbCommitTrans(id)).toBe(0);
      expect((await db.dbQuery(id, 'SELECT x FROM T', [])).rows).toEqual([[1]]);
      await db.dbBeginTrans(id);
      await db.dbExecute(id, 'DELETE FROM T', []);
      expect(await db.dbRollbackTrans(id)).toBe(0);
      expect((await db.dbQuery(id, 'SELECT count(*) FROM T', [])).rows).toEqual([[1]]);
      // the program's own COMMIT resets the level
      await db.dbBeginTrans(id);
      await db.dbExecute(id, 'COMMIT', []);
      expect(await rejects(db.dbCommitTrans(id))).toMatch(/^-2147168242\|/);
    });

    it('a runaway result is out of memory', async () => {
      const id = await db.dbOpen(f('a.db'));
      const runaway = 'WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n) SELECT x FROM n';
      expect(await rejects(Promise.resolve().then(() => db.queryLimited(id, runaway, [], 1000, 256 * 1024 * 1024)))).toMatch(/^7\|Out of memory/);
      const blob = 'SELECT zeroblob(1000) FROM (WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n LIMIT 100) SELECT x FROM n)';
      expect(await rejects(Promise.resolve().then(() => db.queryLimited(id, blob, [], 1_000_000, 50_000)))).toMatch(/^7\|/);
      expect(db.queryLimited(id, blob, [], 1_000_000, 200_000).rows.length).toBe(100);
    });

    it('close and reset invalidate connections; closing an unknown id is harmless', async () => {
      const id = await db.dbOpen(f('c.db'));
      await db.dbClose(id);
      expect(await rejects(db.dbExecute(id, 'SELECT 1', []))).toMatch(/^3420\|Object invalid or no longer set\.$/);
      await db.dbClose(id);
      await db.dbClose(999);
      const a = await db.dbOpen(f('c.db'));
      const b = await db.dbOpen(f('c.db'));
      await db.dbReset();
      expect(await rejects(db.dbQuery(a, 'SELECT 1', []))).toMatch(/^3420\|/);
      expect(await rejects(db.dbBeginTrans(b))).toMatch(/^3420\|/);
    });

    it('blobs, booleans and nulls round-trip', async () => {
      const id = await db.dbOpen(f('b.db'));
      await db.dbExecute(id, 'CREATE TABLE B (k INTEGER, d BLOB, t TEXT)', []);
      const b64 = Buffer.from([0, 1, 2, 255, 128, 0]).toString('base64');
      await db.dbExecute(id, 'INSERT INTO B VALUES (?, ?, ?)', [1, { blob: b64 }, null]);
      await db.dbExecute(id, 'INSERT INTO B VALUES (?, ?, ?)', [true as unknown as number, { blob: '' }, 'héllo']);
      const q = await db.dbQuery(id, 'SELECT k, d, t, typeof(d) AS ty, length(d) AS n FROM B ORDER BY rowid', []);
      if (opts.exactTypes) expect(q.types).toEqual(['INTEGER', 'BLOB', 'TEXT', '', '']);
      else expect(q.types.slice(0, 3)).toEqual(['INTEGER', 'BLOB', 'TEXT']);
      expect(q.rows[0]).toEqual([1, { blob: b64 }, null, 'blob', 6]);
      expect(q.rows[1]).toEqual([1, { blob: '' }, 'héllo', 'blob', 0]);
      expect((await db.dbQuery(id, 'SELECT ? AS a, ? AS b', [{ blob: b64 }, 1.5])).rows).toEqual([[{ blob: b64 }, 1.5]]);
      expect((await db.dbQuery(id, 'SELECT typeof(?) AS a', [4])).rows).toEqual([['integer']]);
    });

    it('errors are Error objects "number|message"', async () => {
      const id = await db.dbOpen(f('e.db'));
      try { await db.dbQuery(id, 'SELECT * FROM Nope', []); expect.unreachable(); } catch (e) {
        expect(e).toBeInstanceOf(Error);
        expect((e as Error).message).toBe('3078|no such table: Nope');
      }
      expect(await rejects(db.dbQuery(77, 'SELECT 1', []))).toBe('3420|Object invalid or no longer set.');
    });
  });
}
