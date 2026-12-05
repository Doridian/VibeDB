// A DatabaseApi on sql.js (SQLite compiled to wasm) for the browser dev harness: a port of vendor/vibebasic/src-tauri/src/db.rs
// (like tests/support/nodeSqliteDb.ts, whose value encoding, result shapes and error numbers it keeps).
// Deviations from db.rs (everything else mirrors it):
//  - "files" are in memory: a path is a key into a SqlJsStore shared by every SqlJsDb of the page. All connections to one path
//    share ONE sql.js Database, so they see each other's writes at once, but also share its transaction: BeginTrans on one
//    connection is visible to the others (the per-connection level is only bookkeeping), and `:memory:` is private per connection.
//  - the parent folder of a path is never checked (there are no folders): only '' and a path ending in a slash give 3044.
//  - declared column types (DbQueryResult.types) are not exposed by sql.js: they are looked up by column name in the tables the
//    SQL mentions (plus `rowid [AS] x`), so an expression named like a column gets that column's type.
//  - sql.js binds a JS integer outside the int32 range as a REAL, and returns every integer as a JS number (no 64-bit precision).
//  - every call is synchronous underneath (no interrupt on dbClose/dbReset, no lock waits); caps are the row/byte caps only.
//  - a program's own COMMIT / END / ROLLBACK is recognised by the start of its SQL (sql.js has no sqlite3_get_autocommit).
//  - dbExecute with params and several statements: only the first runs (sql.js prepare), db.rs raises MultipleStatement.
//  - a closed connection with an open transaction rolls it back (db.rs drops the Connection, which does the same).
//  - persistence is best effort: file bytes go to IndexedDB (debounced, and not while a transaction is open).
import type { Database, SqlJsStatic, SqlValue } from 'sql.js';
import type { DatabaseApi, DbExecResult, DbQueryResult, DbValue } from '@vb/backend/backend';
import { MAX_BYTES, MAX_ROWS, classifySqlError, err, isDaoError } from '../db/dbErrors';

export { MAX_BYTES, MAX_ROWS };

const IDB_NAME = 'vibedb-dev';
const IDB_STORE = 'files';

function idb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => { req.result.createObjectStore(IDB_STORE); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbRun<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await idb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = f(d.transaction(IDB_STORE, mode).objectStore(IDB_STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally { d.close(); }
}

/** The in-memory files: one sql.js Database per path, persisted to IndexedDB. */
export class SqlJsStore {
  private static shared: SqlJsStore | null = null;
  private readonly dbs = new Map<string, Database>();
  /** Total open transaction levels per Database (bookkeeping of the SqlJsDb connections). */
  private readonly txLevels = new Map<Database, number>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(readonly SQL: SqlJsStatic, private readonly persist = true) {}

  /** The store every SqlJsDb uses unless given another. Set by `init`. */
  static get current(): SqlJsStore {
    if (!SqlJsStore.shared) throw new Error('SqlJsStore.init() has not been called.');
    return SqlJsStore.shared;
  }

  /** Creates the page's shared store and loads the persisted files into it. */
  static async init(SQL: SqlJsStatic, persist = true): Promise<SqlJsStore> {
    const s = new SqlJsStore(SQL, persist);
    if (persist) await s.load();
    SqlJsStore.shared = s;
    return s;
  }

  private async load(): Promise<void> {
    try {
      const keys = await idbRun('readonly', s => s.getAllKeys());
      for (const k of keys) {
        const bytes = await idbRun<Uint8Array>('readonly', s => s.get(k));
        if (typeof k === 'string' && bytes) this.dbs.set(k, new this.SQL.Database(bytes));
      }
    } catch { /* no IndexedDB: start empty */ }
  }

  listFiles(): string[] { return [...this.dbs.keys()].sort(); }
  has(path: string): boolean { return this.dbs.has(path); }

  /** The Database of `path`, created empty when missing. */
  getDb(path: string): Database {
    let db = this.dbs.get(path);
    if (!db) { db = new this.SQL.Database(); this.dbs.set(path, db); this.touch(path); }
    return db;
  }

  /** Puts `bytes` in as the file `path` (replacing it); throws "3343|..." when they are not a database. */
  importFile(path: string, bytes: Uint8Array): void {
    let db: Database;
    try {
      db = new this.SQL.Database(bytes);
      db.exec('SELECT count(*) FROM sqlite_master');
    } catch (e) { throw classifySqlError(26, e instanceof Error ? e.message : String(e)); }
    this.dbs.get(path)?.close();
    this.dbs.set(path, db);
    this.touch(path);
  }

  exportFile(path: string): Uint8Array | null { return this.dbs.get(path)?.export() ?? null; }

  deleteFile(path: string): void {
    this.dbs.get(path)?.close();
    this.dbs.delete(path);
    clearTimeout(this.timers.get(path));
    this.timers.delete(path);
    if (this.persist) void idbRun('readwrite', s => s.delete(path)).catch(() => {});
  }

  txLevel(db: Database): number { return this.txLevels.get(db) ?? 0; }
  addTx(db: Database, delta: number): void { this.txLevels.set(db, Math.max(0, this.txLevel(db) + delta)); }

  /** The file changed: save its bytes soon. */
  touch(path: string): void {
    if (!this.persist) return;
    clearTimeout(this.timers.get(path));
    this.timers.set(path, setTimeout(() => this.save(path), 250));
  }

  private save(path: string): void {
    this.timers.delete(path);
    const db = this.dbs.get(path);
    if (!db) return;
    if (this.txLevel(db) > 0) { this.touch(path); return; } // never export inside a transaction
    try { const bytes = db.export(); void idbRun('readwrite', s => s.put(bytes, path)).catch(() => {}); } catch { /* best effort */ }
  }
}

interface Conn { db: Database; path: string; depth: number; memory: boolean }

const b64ToBytes = (s: string): Uint8Array => {
  try { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; } catch { return new Uint8Array(0); }
};
const bytesToB64 = (u: Uint8Array): string => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };

/** db.rs to_sql. */
function toSql(v: DbValue | boolean | unknown[]): SqlValue {
  if (v === null || v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return null;
  if (typeof v === 'object' && typeof (v as { blob?: unknown }).blob === 'string') return b64ToBytes((v as { blob: string }).blob);
  return null;
}

/** db.rs from_sql. */
function fromSql(v: SqlValue): DbValue {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') return v;
  return { blob: bytesToB64(v) };
}

/** A sql.js failure (a thrown string or Error with only a message) as the DAO error. */
function sqlErr(e: unknown): Error {
  if (isDaoError(e)) return e;
  const msg = e instanceof Error ? e.message : String(e);
  const low = msg.toLowerCase();
  let code = 0;
  if (low.includes('constraint failed')) code = 19;
  else if (low.includes('database is locked') || low.includes('database table is locked')) code = 5;
  else if (low.includes('readonly database')) code = 8;
  else if (low.includes('file is not a database') || low.includes('malformed')) code = 26;
  else if (low.includes('unable to open')) code = 14;
  return classifySqlError(code, msg);
}

const ENDS_TX = /^\s*(commit|end|rollback)\b(?!\s+(to\b|transaction\s+to\b))/i;

export class SqlJsDb implements DatabaseApi {
  private next = 0;
  private conns = new Map<number, Conn>();
  private readonly store: SqlJsStore;

  constructor(store?: SqlJsStore) { this.store = store ?? SqlJsStore.current; }

  async dbOpen(path: string): Promise<number> {
    if (path === '' || /[\\/]$/.test(path)) throw err(3044, `'${path}' isn't a valid path.`);
    const memory = path === ':memory:';
    let db: Database;
    try {
      db = memory ? new this.store.SQL.Database() : this.store.getDb(path);
      db.exec('SELECT count(*) FROM sqlite_master');
      db.exec('PRAGMA foreign_keys = ON');   // db.rs enforces relationships on every connection
    } catch (e) { throw sqlErr(e); }
    const id = ++this.next;
    this.conns.set(id, { db, path, depth: 0, memory });
    return id;
  }

  private with<T>(id: number, f: (c: Conn) => T): T {
    const c = this.conns.get(id);
    if (!c) throw err(3420, 'Object invalid or no longer set.');
    return f(c);
  }

  private setDepth(c: Conn, depth: number): void {
    this.store.addTx(c.db, depth - c.depth);
    c.depth = depth;
    if (depth === 0 && !c.memory) this.store.touch(c.path);
  }

  private one(db: Database, sql: string): number {
    const r = db.exec(sql);
    return Number(r[0]?.values[0]?.[0] ?? 0);
  }

  async dbBeginTrans(id: number): Promise<number> {
    return this.with(id, c => {
      try { c.db.run(c.depth === 0 ? 'BEGIN' : `SAVEPOINT vb_trans${c.depth}`); } catch (e) { throw sqlErr(e); }
      this.setDepth(c, c.depth + 1);
      return c.depth;
    });
  }

  private endTrans(id: number, commit: boolean): number {
    return this.with(id, c => {
      if (c.depth === 0) throw err(-2147168242, 'No transaction is active.');
      const level = c.depth - 1;
      const sql = level === 0 ? (commit ? 'COMMIT' : 'ROLLBACK')
        : commit ? `RELEASE vb_trans${level}` : `ROLLBACK TO vb_trans${level}; RELEASE vb_trans${level}`;
      try { c.db.exec(sql); } catch (e) { throw sqlErr(e); }
      this.setDepth(c, level);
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
    return this.with(id, ({ db }) => {
      let st;
      try {
        st = db.prepare(sql);
        st.bind(params.map(toSql));
        const columns = st.getColumnNames();
        const types = this.declaredTypes(db, sql, columns);
        const out: DbValue[][] = [];
        let bytes = 0;
        while (st.step()) {
          if (out.length >= maxRows) throw err(7, 'Out of memory');
          const row: DbValue[] = [];
          for (const v of st.get()) {
            bytes += 16 + (typeof v === 'string' ? new TextEncoder().encode(v).length : v instanceof Uint8Array ? v.byteLength : 8);
            row.push(fromSql(v));
          }
          if (bytes > maxBytes) throw err(7, 'Out of memory');
          out.push(row);
        }
        return { columns, types, rows: out };
      } catch (e) { throw sqlErr(e); } finally { st?.free(); }
    });
  }

  /** Declared types by column name in the tables `sql` mentions (sql.js has no sqlite3_column_decltype). */
  private declaredTypes(db: Database, sql: string, columns: string[]): string[] {
    const words = new Set(sql.toLowerCase().match(/[\p{L}\p{N}_$]+/gu) ?? []);
    const decl = new Map<string, string>();
    const tables = db.exec("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')")[0]?.values ?? [];
    let mentioned = false;
    for (const [t] of tables) {
      if (typeof t !== 'string' || !words.has(t.toLowerCase())) continue;
      mentioned = true;
      try {
        for (const r of db.exec(`PRAGMA table_info("${t.replace(/"/g, '""')}")`)[0]?.values ?? []) {
          const k = String(r[1]).toLowerCase();
          if (!decl.has(k)) decl.set(k, String(r[2] ?? ''));
        }
      } catch { /* a view over a missing table */ }
    }
    const rowids = new Map<string, string>();
    if (mentioned) for (const m of sql.matchAll(/\b(?:rowid|oid|_rowid_)\b(?:\s+as)?\s+([\p{L}_][\p{L}\p{N}_$]*)/giu)) rowids.set(m[1]!.toLowerCase(), 'INTEGER');
    return columns.map(c => {
      const k = c.toLowerCase();
      if (rowids.has(k) || (mentioned && (k === 'rowid' || k === 'oid' || k === '_rowid_') && !decl.has(k))) return 'INTEGER';
      return decl.get(k) ?? '';
    });
  }

  async dbExecute(id: number, sql: string, params: DbValue[]): Promise<DbExecResult> {
    return this.with(id, c => {
      const { db } = c;
      try {
        // only a moved total_changes means this SQL changed rows (see NodeSqliteDb)
        const before = this.one(db, 'SELECT total_changes()');
        let rowsAffected: number;
        if (params.length === 0) {
          db.exec(sql);
          rowsAffected = this.one(db, 'SELECT changes()');
        } else {
          const st = db.prepare(sql);
          try {
            if (st.getColumnNames().length > 0) throw err(3065, 'Cannot execute a select query.');
            st.run(params.map(toSql));
          } finally { st.free(); }
          rowsAffected = db.getRowsModified();
        }
        if (this.one(db, 'SELECT total_changes()') === before) rowsAffected = 0;
        if (ENDS_TX.test(sql)) this.setDepth(c, 0);
        if (!c.memory) this.store.touch(c.path);
        return { rowsAffected, lastInsertRowid: this.one(db, 'SELECT last_insert_rowid()') };
      } catch (e) { throw sqlErr(e); }
    });
  }

  private drop(c: Conn): void {
    if (c.depth > 0) { try { c.db.run('ROLLBACK'); } catch { /* already ended */ } this.setDepth(c, 0); }
    if (c.memory) try { c.db.close(); } catch { /* already closed */ }
  }

  async dbClose(id: number): Promise<void> {
    const c = this.conns.get(id);
    this.conns.delete(id);
    if (c) this.drop(c);
  }

  async dbReset(): Promise<void> {
    const all = [...this.conns.values()];
    this.conns.clear();
    for (const c of all) this.drop(c);
  }
}

export const listFiles = (): string[] => SqlJsStore.current.listFiles();
export const deleteFile = (path: string): void => SqlJsStore.current.deleteFile(path);
