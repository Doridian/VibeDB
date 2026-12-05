import { describe, expect, it } from 'vitest';
import initSqlJs from 'sql.js';
import { SqlJsDb, SqlJsStore } from '../src/dev/sqljsDb';
import { defineDbSuite, rejects } from './support/dbSuite';

const SQL = await initSqlJs();
let n = 0;

defineDbSuite('SqlJsDb', () => {
  const store = new SqlJsStore(SQL, false);
  const prefix = `/dev/t${++n}/`;
  return { db: new SqlJsDb(store), path: name => prefix + name, cleanup: () => {} };
}, { exactTypes: false });

describe('SqlJsDb (store specifics)', () => {
  it('files are listed, exported, imported and deleted; two SqlJsDb share a store', async () => {
    const store = new SqlJsStore(SQL, false);
    const a = new SqlJsDb(store), b = new SqlJsDb(store);
    expect(await rejects(a.dbOpen('/dev/'))).toMatch(/^3044\|/);
    const ia = await a.dbOpen('/dev/s.vdb');
    await a.dbExecute(ia, 'CREATE TABLE T (x); INSERT INTO T VALUES (5)', []);
    expect(store.listFiles()).toEqual(['/dev/s.vdb']);
    expect((await b.dbQuery(await b.dbOpen('/dev/s.vdb'), 'SELECT x FROM T', [])).rows).toEqual([[5]]);
    const bytes = store.exportFile('/dev/s.vdb')!;
    expect(bytes.length).toBeGreaterThan(0);
    store.importFile('/dev/copy.vdb', bytes);
    expect((await a.dbQuery(await a.dbOpen('/dev/copy.vdb'), 'SELECT x FROM T', [])).rows).toEqual([[5]]);
    expect(() => store.importFile('/dev/junk.db', new TextEncoder().encode('this is certainly not a sqlite database file, no way'))).toThrow(/^3343\|/);
    expect(store.has('/dev/junk.db')).toBe(false);
    store.deleteFile('/dev/s.vdb');
    expect(store.listFiles()).toEqual(['/dev/copy.vdb']);
  });

  it('a closed connection rolls its open transaction back', async () => {
    const a = new SqlJsDb(new SqlJsStore(SQL, false));
    const id = await a.dbOpen('/dev/r.db');
    await a.dbExecute(id, 'CREATE TABLE T (x)', []);
    await a.dbBeginTrans(id);
    await a.dbExecute(id, 'INSERT INTO T VALUES (1)', []);
    await a.dbClose(id);
    expect((await a.dbQuery(await a.dbOpen('/dev/r.db'), 'SELECT count(*) FROM T', [])).rows).toEqual([[0]]);
  });
});
