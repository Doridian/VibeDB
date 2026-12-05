// An in-process DatabaseApi on node:sqlite, a port of vendor/vibebasic/src-tauri/src/db.rs for headless tests.
// Deviations from db.rs (everything else mirrors it, see the comments at each function):
//  - every call is synchronous underneath (the methods only return promises), so there is no interrupt of running queries
//    on dbClose/dbReset and no waiting for a connection lock; a runaway query is stopped by the row/byte caps only.
//  - invalid base64 in a {blob} value decodes leniently through Buffer (Rust gives an empty blob).
//  - JS cannot tell 2 from 2.0: an integral number always binds as an INTEGER (Rust binds a JSON float 2.0 as REAL).
//  - non-finite reals (Infinity, NaN) come out as null, as in Rust; integers beyond 2^53 lose precision as a JS number.
//  - a `file:` URI path is not guaranteed to be treated as a URI (node:sqlite decides), rusqlite sets SQLITE_OPEN_URI.
//  - TEXT is decoded by node as UTF-8 (invalid bytes: U+FFFD like Rust's lossy decoding, but not byte-identical in size accounting).
//  - dbExecute with params and several statements: node's prepare() runs only the first; rusqlite raises MultipleStatement.
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import * as fs from 'node:fs';
import { MAX_BYTES, MAX_ROWS, classifySqlError, err, isDaoError } from '../../src/db/dbErrors';
import type { DatabaseApi, DbExecResult, DbQueryResult, DbValue } from '@vb/backend/backend';

export { MAX_ROWS, MAX_BYTES };

/** A SQLite error as the DAO error a VB6 program would see (db.rs sql_err). */
function sqlErr(e: unknown): Error {
  if (isDaoError(e)) return e;
  const msg = e instanceof Error ? e.message : String(e);
  const code = typeof (e as { errcode?: unknown })?.errcode === 'number' ? (e as { errcode: number }).errcode & 0xff : 0;
  return classifySqlError(code, msg);
}

type SqlParam = null | bigint | number | string | Uint8Array;

/** db.rs to_sql. */
function toSql(v: DbValue | boolean | unknown[]): SqlParam {
  if (v === null || v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1n : 0n;
  if (typeof v === 'number') return Number.isInteger(v) && Number.isSafeInteger(v) ? BigInt(v) : (Number.isFinite(v) ? v : 0);
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return null;
  if (typeof v === 'object' && typeof (v as { blob?: unknown }).blob === 'string') return new Uint8Array(Buffer.from((v as { blob: string }).blob, 'base64'));
  return null;
}

/** db.rs from_sql (the statement reads integers as bigint, blobs as Uint8Array). */
function fromSql(v: unknown): DbValue {
  if (v === null || v === undefined) return null;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') return v;
  if (ArrayBuffer.isView(v)) return { blob: Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64') };
  return null;
}

interface Db { conn: DatabaseSync; depth: number }

export class NodeSqliteDb implements DatabaseApi {
  private next = 0;
  private conns = new Map<number, Db>();

  /** Opens (and creates when missing) the database file at `path`; error 3044 when its folder does not exist. */
  async dbOpen(path: string): Promise<number> {
    const invalid = () => err(3044, `'${path}' isn't a valid path.`);
    if (path === '') throw invalid();
    if (path !== ':memory:') {
      if (isDir(path)) throw invalid();
      const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
      const parent = slash < 0 ? '' : slash === 0 ? '/' : path.slice(0, slash);
      if (parent !== '' && !isDir(parent)) throw invalid();
    }
    let conn: DatabaseSync;
    try {
      conn = new DatabaseSync(path, { timeout: 2000, enableForeignKeyConstraints: false });
      // a file that is not a database fails here rather than on the first query
      try { conn.prepare('SELECT count(*) FROM sqlite_master').get(); } catch (e) { conn.close(); throw e; }
    } catch (e) { throw sqlErr(e); }
    const id = ++this.next;
    this.conns.set(id, { conn, depth: 0 });
    return id;
  }

  private with<T>(id: number, f: (db: Db) => T): T {
    const db = this.conns.get(id);
    if (!db) throw err(3420, 'Object invalid or no longer set.');
    // the program's own SQL may have ended the transaction (COMMIT / ROLLBACK)
    if (!db.conn.isTransaction) db.depth = 0;
    return f(db);
  }

  /** ADO BeginTrans: BEGIN, or a savepoint inside a transaction. Returns the new level (1 for the outermost). */
  async dbBeginTrans(id: number): Promise<number> {
    return this.with(id, db => {
      try { db.conn.exec(db.depth === 0 ? 'BEGIN' : `SAVEPOINT vb_trans${db.depth}`); } catch (e) { throw sqlErr(e); }
      return ++db.depth;
    });
  }

  private endTrans(id: number, commit: boolean): number {
    return this.with(id, db => {
      if (db.depth === 0) throw err(-2147168242, 'No transaction is active.');
      const level = db.depth - 1;
      const sql = level === 0 ? (commit ? 'COMMIT' : 'ROLLBACK')
        : commit ? `RELEASE vb_trans${level}` : `ROLLBACK TO vb_trans${level}; RELEASE vb_trans${level}`;
      try { db.conn.exec(sql); } catch (e) { throw sqlErr(e); }
      db.depth = level;
      return level;
    });
  }
  async dbCommitTrans(id: number): Promise<number> { return this.endTrans(id, true); }
  async dbRollbackTrans(id: number): Promise<number> { return this.endTrans(id, false); }

  async dbQuery(id: number, sql: string, params: DbValue[]): Promise<DbQueryResult> {
    return this.queryLimited(id, sql, params, MAX_ROWS, MAX_BYTES);
  }

  /** Public for tests: dbQuery with other caps (db.rs query_limited). */
  queryLimited(id: number, sql: string, params: DbValue[], maxRows: number, maxBytes: number): DbQueryResult {
    return this.with(id, ({ conn }) => {
      try {
        const st = conn.prepare(sql);
        const cols = st.columns();
        const columns = cols.map(c => c.name);
        const types = cols.map(c => c.type ?? '');
        st.setReadBigInts(true);
        st.setReturnArrays(true);
        const out: DbValue[][] = [];
        let bytes = 0;
        for (const r of st.iterate(...params.map(toSql)) as Iterable<unknown[]>) {
          if (out.length >= maxRows) throw err(7, 'Out of memory');
          const row: DbValue[] = [];
          for (let i = 0; i < columns.length; i++) {
            const v = r[i];
            bytes += 16 + (typeof v === 'string' ? Buffer.byteLength(v) : ArrayBuffer.isView(v) ? v.byteLength : 8);
            row.push(fromSql(v));
          }
          if (bytes > maxBytes) throw err(7, 'Out of memory');
          out.push(row);
        }
        return { columns, types, rows: out };
      } catch (e) { throw sqlErr(e); }
    });
  }

  /** One statement with `params`; without params the SQL may hold several statements (rowsAffected is the last one's). */
  async dbExecute(id: number, sql: string, params: DbValue[]): Promise<DbExecResult> {
    return this.with(id, ({ conn }) => {
      try {
        const one = (q: string): number => {
          const s: StatementSync = conn.prepare(q);
          s.setReadBigInts(true);
          return Number((s.get() as Record<string, bigint>).v);
        };
        // sqlite3_changes keeps the last INSERT/UPDATE/DELETE's count through statements that change no rows (CREATE, DROP, SELECT):
        // only a moved total_changes means this SQL changed rows
        const before = one('SELECT total_changes() AS v');
        let rowsAffected: number;
        if (params.length === 0) {
          conn.exec(sql);
          rowsAffected = one('SELECT changes() AS v');
        } else {
          const st = conn.prepare(sql);
          if (st.columns().length > 0) throw err(3065, 'Cannot execute a select query.');
          rowsAffected = Number(st.run(...params.map(toSql)).changes);
        }
        if (one('SELECT total_changes() AS v') === before) rowsAffected = 0;
        return { rowsAffected, lastInsertRowid: one('SELECT last_insert_rowid() AS v') };
      } catch (e) { throw sqlErr(e); }
    });
  }

  /** Closing an unknown id is not an error. */
  async dbClose(id: number): Promise<void> {
    const db = this.conns.get(id);
    this.conns.delete(id);
    if (db) try { db.conn.close(); } catch { /* already closed */ }
  }

  /** Every connection closed (the id counter keeps counting, as in db.rs). */
  async dbReset(): Promise<void> {
    const all = [...this.conns.values()];
    this.conns.clear();
    for (const db of all) try { db.conn.close(); } catch { /* already closed */ }
  }
}

function isDir(p: string): boolean {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}
