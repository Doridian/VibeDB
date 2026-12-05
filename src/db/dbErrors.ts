// Pure logic shared by the in-process DatabaseApi ports (tests/support/nodeSqliteDb.ts, src/dev/sqljsDb.ts), mirroring db.rs.

/** A query returns at most this many rows ... */
export const MAX_ROWS = 1_000_000;
/** ... and about this many bytes of values. */
export const MAX_BYTES = 256 * 1024 * 1024;

/** The DAO-style error "<n>|<msg>". */
export const err = (n: number, msg: string): Error => new Error(`${n}|${msg}`);

// SQLite primary result codes
export const SQLITE_BUSY = 5, SQLITE_LOCKED = 6, SQLITE_READONLY = 8, SQLITE_CANTOPEN = 14, SQLITE_CONSTRAINT = 19, SQLITE_NOTADB = 26;

/** The message's own "<n>|" prefix means it is already a DAO error. */
export const isDaoError = (e: unknown): e is Error => e instanceof Error && /^-?\d+\|/.test(e.message);

/** A SQLite error (primary result `code`, 0 when unknown) as the DAO error a VB6 program would see (db.rs sql_err). */
export function classifySqlError(code: number, msg: string): Error {
  const low = msg.toLowerCase();
  switch (code) {
    case SQLITE_CONSTRAINT:
      return err(low.includes('unique') || low.includes('primary key') ? 3022 : low.includes('not null') ? 3314
        : low.includes('foreign key') ? 3201 : 3317, msg);
    case SQLITE_BUSY: case SQLITE_LOCKED: return err(3260, msg);
    case SQLITE_READONLY: return err(3027, msg);
    case SQLITE_NOTADB: return err(3343, msg);
    case SQLITE_CANTOPEN: return err(3024, msg);
  }
  if (low.includes('no such table')) return err(3078, msg);
  if (low.includes('no such column')) return err(3061, msg);
  if (low.includes('syntax error') || low.includes('incomplete input')) return err(3075, msg);
  return err(3146, msg);
}
