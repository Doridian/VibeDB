// The run session of a VibeDB program: VibeBasic's RunSession plus the database application's global objects.
// For now that is CurrentDb (a DAO Database on the open .vdb). DoCmd, Application, Forms! and the domain functions follow
// in phase 7.

import type { VBObject } from '@vb/lang/host';
import { VBRuntimeError } from '@vb/lang/errors';
import { DbConnection, type DbSession } from '@vb/run/data/dbSession';
import { DatabaseObject } from '@vb/run/data/dbObjects';
import type { FormHost } from '@vb/run/formHost';
import { RunSession, type SessionCallbacks } from '@vb/run/session';
import type { Project } from '@vb/model/types';
import type { DbValue } from '@vb/backend/backend';

/** The database a program runs against. */
export interface AccessContext {
  /** Full path of the .vdb file. */
  dbPath: string;
  /** CurrentDb.Name. */
  dbName: string;
}

/**
 * A DbConnection whose SQLite connection opens on first use. Host names resolve synchronously, but opening a database
 * is asynchronous, so CurrentDb hands out a Database on this and the first statement waits for the real connection.
 */
class LazyConnection extends DbConnection {
  private real: Promise<DbConnection> | null = null;

  constructor(private readonly connect: () => Promise<DbConnection>, path: string, session: DbSession) {
    // the base class's api and id are never used: every call goes to the real connection
    super(null as never, -1, path, session);
  }

  private conn(): Promise<DbConnection> { return this.real ??= this.connect(); }

  override async close(): Promise<void> { /* CurrentDb shares the program's connection: it stays open */ }
  override async query(sql: string, params: DbValue[] = []) { return (await this.conn()).query(sql, params); }
  override async execute(sql: string, params: DbValue[] = []) { return (await this.conn()).execute(sql, params); }
  override async transaction(op: 'begin' | 'commit' | 'rollback') { return (await this.conn()).transaction(op); }
}

export class AccessSession extends RunSession {
  private currentDbObj: DatabaseObject | null = null;

  constructor(project: Project, formHost: FormHost, cb: SessionCallbacks, readonly ctx: AccessContext) {
    super(project, formHost, cb, 'ide');
  }

  override resolveName(moduleName: string, name: string): VBObject | undefined {
    const own = super.resolveName(moduleName, name);
    if (own) return own;
    switch (name.toLowerCase()) {
      case 'currentdb': return this.currentDb();
    }
    return undefined;
  }

  /** CurrentDb: one Database object per run, on the data controls' shared connection to the .vdb file. */
  private currentDb(): DatabaseObject {
    if (!this.currentDbObj) {
      const db = this.db();
      this.currentDbObj = new DatabaseObject(new LazyConnection(() => this.connectWithKeys(db), this.ctx.dbPath, db), this.ctx.dbName);
    }
    return this.currentDbObj;
  }

  /** The program's connection to the .vdb, enforcing relationships (SQLite leaves foreign keys off per connection). */
  private async connectWithKeys(db: DbSession): Promise<DbConnection> {
    const conn = await db.connect(this.ctx.dbPath);
    await conn.execute('PRAGMA foreign_keys=ON');
    return conn;
  }

  /** Runs one procedure of a standard module (the Run Sub command); the program ends when it returns and no form is open. */
  async runProcedure(moduleName: string, proc: string): Promise<void> {
    if (!this.program.hasProcedure(moduleName, proc)) throw new VBRuntimeError(35, `Sub or Function not defined: ${moduleName}.${proc}`);
    await this.fire(moduleName, proc, []);
  }
}
