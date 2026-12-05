// A .vdb database: one SQLite file. The user's tables are plain SQLite tables; everything else (queries, forms, reports,
// modules, and later the field properties SQLite cannot express) lives in vdb_* system tables in the same file.

import type { DbExecResult, DbQueryResult, DbValue, VdbApi } from '../backend/vdbApi';

/** Bumped when the vdb_* tables change shape (migrations then run in `ensureSchema`). */
export const VDB_FORMAT = 2;

export type ObjectKind = 'query' | 'form' | 'report' | 'module';
export const OBJECT_KINDS: readonly ObjectKind[] = ['query', 'form', 'report', 'module'];

/** Runs statements: the database itself, or the inside of a transaction. */
export interface SqlRunner {
  query(sql: string, params?: DbValue[]): Promise<DbQueryResult>;
  execute(sql: string, params?: DbValue[]): Promise<DbExecResult>;
}

export interface VdbObject { id: number; kind: ObjectKind; name: string; data: string; created: string; modified: string }

const SCHEMA = `
CREATE TABLE IF NOT EXISTS vdb_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS vdb_tabledefs (name TEXT PRIMARY KEY COLLATE NOCASE, def TEXT NOT NULL, modified TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS vdb_objects (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL COLLATE NOCASE,
  data TEXT NOT NULL DEFAULT '',
  created TEXT NOT NULL,
  modified TEXT NOT NULL,
  UNIQUE (kind, name)
);
`;

/** True for a table name the user sees (not SQLite's own and not VibeDB's system tables). */
export function isUserTable(name: string): boolean {
  const l = name.toLowerCase();
  return !l.startsWith('sqlite_') && !l.startsWith('vdb_');
}

/** A name for a new object: `base1`, `base2` ... (the first one not in `taken`, compared without case). */
export function nextName(base: string, taken: Iterable<string>): string {
  const t = new Set([...taken].map(n => n.toLowerCase()));
  for (let i = 1; ; i++) if (!t.has(`${base}${i}`.toLowerCase())) return `${base}${i}`;
}

/** Object names follow the classic rules: up to 64 characters, no leading space, none of . ! ` [ ] or control characters. */
export function validObjectName(name: string): boolean {
  // eslint-disable-next-line no-control-regex
  return name.length > 0 && name.length <= 64 && !name.startsWith(' ') && !/[.!`[\]\x00-\x1f]/.test(name);
}

const now = (): string => new Date().toISOString();

export class VdbFile {
  private closed = false;
  /** Every statement goes through this chain, so a transaction's statements never interleave with others. */
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(private readonly api: VdbApi, private readonly id: number, readonly path: string) {}

  /** Opens (or creates) the database at `path` and makes sure the system tables exist. */
  static async open(api: VdbApi, path: string): Promise<VdbFile> {
    const id = await api.open(path);
    const f = new VdbFile(api, id, path);
    try {
      await f.ensureSchema();
    } catch (e) {
      await api.close(id).catch(() => {});
      throw e;
    }
    return f;
  }

  /** The file name without folder and extension ("Northwind" for /x/Northwind.vdb). */
  get name(): string {
    const base = this.path.split(/[\\/]/).pop() ?? this.path;
    return base.replace(/\.vdb$/i, '');
  }

  private async ensureSchema(): Promise<void> {
    // WAL lets the running program's connection read and write while the Database Window has the file open
    await this.api.query(this.id, 'PRAGMA journal_mode=WAL');
    await this.api.execute(this.id, 'PRAGMA foreign_keys=ON');
    await this.api.execute(this.id, SCHEMA);
    const r = await this.api.query(this.id, "SELECT value FROM vdb_meta WHERE key = 'format'");
    const format = r.rows.length ? Number(r.rows[0][0]) : 0;
    if (format > VDB_FORMAT) throw new Error(`This database was made by a newer version of VibeDB (format ${format}).`);
    if (format < VDB_FORMAT) {
      await this.api.execute(this.id, "INSERT OR REPLACE INTO vdb_meta (key, value) VALUES ('format', ?)", [String(VDB_FORMAT)]);
      if (format === 0) await this.api.execute(this.id, "INSERT OR IGNORE INTO vdb_meta (key, value) VALUES ('created', ?)", [now()]);
    }
  }

  private check(): void { if (this.closed) throw new Error('The database is closed.'); }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  query(sql: string, params: DbValue[] = []) { this.check(); return this.enqueue(() => this.api.query(this.id, sql, params)); }
  execute(sql: string, params: DbValue[] = []) { this.check(); return this.enqueue(() => this.api.execute(this.id, sql, params)); }

  /**
   * Runs `fn` in a transaction that nothing else on this connection interleaves with: committed when it resolves, rolled
   * back when it throws. `foreignKeysOff`: foreign keys are not enforced during it (a table rebuild); `fn` must run
   * `PRAGMA foreign_key_check` on the tables it touched.
   */
  transaction<T>(fn: (tx: SqlRunner) => Promise<T>, o: { foreignKeysOff?: boolean } = {}): Promise<T> {
    this.check();
    const tx: SqlRunner = {
      query: (sql, params = []) => this.api.query(this.id, sql, params),
      execute: (sql, params = []) => this.api.execute(this.id, sql, params),
    };
    return this.enqueue(async () => {
      if (o.foreignKeysOff) await tx.execute('PRAGMA foreign_keys=OFF');
      try {
        await tx.execute('BEGIN IMMEDIATE');
        let result: T;
        try {
          result = await fn(tx);
          await tx.execute('COMMIT');
        } catch (e) {
          await tx.execute('ROLLBACK').catch(() => {});
          throw e;
        }
        return result;
      } finally {
        if (o.foreignKeysOff) await tx.execute('PRAGMA foreign_keys=ON').catch(() => {});
      }
    });
  }

  /** The user's tables, sorted by name. */
  async tables(): Promise<string[]> {
    const r = await this.query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name COLLATE NOCASE");
    return r.rows.map(row => String(row[0])).filter(isUserTable);
  }

  async objects(kind: ObjectKind): Promise<VdbObject[]> {
    const r = await this.query('SELECT id, kind, name, data, created, modified FROM vdb_objects WHERE kind = ? ORDER BY name COLLATE NOCASE', [kind]);
    return r.rows.map(rowToObject);
  }

  async getObject(kind: ObjectKind, name: string): Promise<VdbObject | null> {
    const r = await this.query('SELECT id, kind, name, data, created, modified FROM vdb_objects WHERE kind = ? AND name = ?', [kind, name]);
    return r.rows.length ? rowToObject(r.rows[0]) : null;
  }

  /** Creates the object or replaces its data. */
  async saveObject(kind: ObjectKind, name: string, data: string): Promise<void> {
    if (!validObjectName(name)) throw new Error(`'${name}' is not a valid name.`);
    const t = now();
    await this.execute(
      'INSERT INTO vdb_objects (kind, name, data, created, modified) VALUES (?, ?, ?, ?, ?) ' +
      'ON CONFLICT (kind, name) DO UPDATE SET data = excluded.data, modified = excluded.modified',
      [kind, name, data, t, t]);
  }

  async renameObject(kind: ObjectKind, from: string, to: string): Promise<void> {
    if (!validObjectName(to)) throw new Error(`'${to}' is not a valid name.`);
    await this.execute('UPDATE vdb_objects SET name = ?, modified = ? WHERE kind = ? AND name = ?', [to, now(), kind, from]);
  }

  async deleteObject(kind: ObjectKind, name: string): Promise<void> {
    await this.execute('DELETE FROM vdb_objects WHERE kind = ? AND name = ?', [kind, name]);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.api.close(this.id);
  }
}

function rowToObject(row: DbValue[]): VdbObject {
  return {
    id: Number(row[0]), kind: String(row[1]) as ObjectKind, name: String(row[2]), data: String(row[3] ?? ''),
    created: String(row[4]), modified: String(row[5]),
  };
}
