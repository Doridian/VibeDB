// The designer's database connections (src-tauri/src/vdb.rs): the Database Window, table and query designers and the
// object store talk to the open .vdb file through these. They are kept apart from the running program's connections
// (VibeBasic's DatabaseApi), because VibeBasic closes every one of those at the end of each run.

import { invoke } from '@tauri-apps/api/core';
import type { DatabaseApi, DbExecResult, DbQueryResult, DbValue } from '@vb/backend/backend';

export type { DbExecResult, DbQueryResult, DbValue };

/** Every call rejects with "number|description", like VibeBasic's DatabaseApi. */
export interface VdbApi {
  open(path: string): Promise<number>;
  query(id: number, sql: string, params?: DbValue[]): Promise<DbQueryResult>;
  /** Without params the SQL may hold several statements. */
  execute(id: number, sql: string, params?: DbValue[]): Promise<DbExecResult>;
  close(id: number): Promise<void>;
}

/** The desktop app: the vdb_* commands. */
export class TauriVdbApi implements VdbApi {
  private async call<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
    try {
      return await invoke<T>(cmd, args);
    } catch (e) {
      throw e instanceof Error ? e : new Error(String(e));
    }
  }
  open(path: string): Promise<number> { return this.call('vdb_open', { path }); }
  query(id: number, sql: string, params: DbValue[] = []): Promise<DbQueryResult> { return this.call('vdb_query', { id, sql, params }); }
  execute(id: number, sql: string, params: DbValue[] = []): Promise<DbExecResult> { return this.call('vdb_execute', { id, sql, params }); }
  close(id: number): Promise<void> { return this.call('vdb_close', { id }); }
}

/** A VdbApi over any DatabaseApi (tests use an in-process SQLite one). */
export function vdbApiOver(api: DatabaseApi): VdbApi {
  return {
    open: path => api.dbOpen(path),
    query: (id, sql, params = []) => api.dbQuery(id, sql, params),
    execute: (id, sql, params = []) => api.dbExecute(id, sql, params),
    close: id => api.dbClose(id),
  };
}

/** "3078|no such table: X" -> { number: 3078, message: "no such table: X" }. */
export function parseDbError(e: unknown): { number: number; message: string } {
  const msg = e instanceof Error ? e.message : String(e);
  const m = /^(-?\d+)\|([\s\S]*)$/.exec(msg);
  return m ? { number: Number(m[1]), message: m[2] } : { number: 0, message: msg };
}
