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
import type { VBRef, VBValue } from '@vb/lang/values';
import type { VdbFile } from '../db/vdbFile';
import type { QueryStore } from '../query/queryStore';
import type { SchemaStore } from '../schema/schemaStore';
import { parseForm, type FormDef } from '../forms/formModel';
import { FormRuntime, type FormEnv, type OpenFormOptions } from '../forms/run/formRuntime';
import { CALC_PREFIX, type PreparedModule } from '../forms/run/formModule';

/** The database a program runs against. */
export interface AccessContext {
  /** Full path of the .vdb file. */
  dbPath: string;
  /** CurrentDb.Name. */
  dbName: string;
  /** Forms in Form view (absent: the program cannot open forms). */
  forms?: FormsContext;
}

/** What the session needs to open the database's forms. */
export interface FormsContext {
  vdb: VdbFile;
  schema: SchemaStore;
  queries: QueryStore;
  /** The MDI area the form windows open in. */
  mdiHost: HTMLElement;
  /** The forms' modules as the program was compiled with them, by lower-case form name. */
  prepared: Map<string, PreparedModule>;
  /** The form to open when the program starts (Form view from the Database Window). */
  startForm?: { name: string; opts?: OpenFormOptions };
  /** Something the user should see (a form that cannot open). */
  error(e: unknown): void;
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
  /** The open forms (main forms; subforms belong to theirs). */
  readonly openForms: FormRuntime[] = [];
  /** The form instance whose code runs, by lower-case module name (`Me`). */
  private running = new Map<string, FormRuntime[]>();

  constructor(project: Project, formHost: FormHost, cb: SessionCallbacks, readonly ctx: AccessContext) {
    super(project, formHost, cb, 'ide');
  }

  override resolveName(moduleName: string, name: string): VBObject | undefined {
    const form = this.formOfModule(moduleName);
    if (form) {
      if (name.toLowerCase() === 'me') return form.obj;
      const c = form.ctl(name);
      if (c) return c.obj;
    }
    const own = super.resolveName(moduleName, name);
    if (own) return own;
    switch (name.toLowerCase()) {
      case 'currentdb': return this.currentDb();
    }
    return undefined;
  }

  /** The instance a form module's code runs for: the one whose event runs, else the newest open one. */
  private formOfModule(moduleName: string): FormRuntime | undefined {
    let l = moduleName.toLowerCase();
    if (l.startsWith(CALC_PREFIX.toLowerCase())) l = `form_${l.slice(CALC_PREFIX.length)}`;   // calculated controls: the form's Me
    const stack = this.running.get(l);
    if (stack?.length) return stack[stack.length - 1];
    for (let i = this.allOpen.length - 1; i >= 0; i--) if (this.allOpen[i].moduleName.toLowerCase() === l) return this.allOpen[i];
    return undefined;
  }
  /** Every open form, subforms too (in the order they opened). */
  private allOpen: FormRuntime[] = [];

  /** Opens a form of the database in Form view. Resolves when it is open (Form_Open may cancel: then null). */
  async openForm(name: string, opts?: OpenFormOptions): Promise<FormRuntime | null> {
    const fc = this.ctx.forms;
    if (!fc) throw new VBRuntimeError(2102, `The form name '${name}' is misspelled or refers to a form that doesn't exist.`);
    const existing = this.openForms.find(f => f.name.toLowerCase() === name.toLowerCase() && !f.isClosed);
    if (existing) { existing.focusForm(); return existing; }
    const def = await this.loadForm(name);
    if (!def) throw new VBRuntimeError(2102, `The form name '${name}' is misspelled or refers to a form that doesn't exist.`);
    const rt = new FormRuntime(name, def, this.formEnv(fc));
    this.openForms.push(rt);
    let ok = false;
    try {
      ok = await rt.open();
    } finally {
      if (!ok) { this.openForms.splice(this.openForms.indexOf(rt), 1); rt.dispose(); this.formGone(rt); }
    }
    return ok ? rt : null;
  }

  private async loadForm(name: string): Promise<FormDef | null> {
    const o = await this.ctx.forms!.vdb.getObject('form', name);
    return o ? parseForm(o.data) : null;
  }

  private formEnv(fc: FormsContext): FormEnv {
    return {
      vdb: fc.vdb, schema: fc.schema, queries: fc.queries, mdiHost: fc.mdiHost,
      fire: async (rt, proc, args: VBRef[]) => {
        const l = rt.moduleName.toLowerCase();
        const stack = this.running.get(l) ?? [];
        this.running.set(l, stack);
        stack.push(rt);
        try { await this.fire(rt.moduleName, proc, args); } finally { stack.splice(stack.lastIndexOf(rt), 1); }
      },
      hasProc: (rt, proc) => !this.ended && this.program.hasProcedure(rt.moduleName, proc),
      call: async (rt, fn): Promise<VBValue> => {
        const calc = rt.calcModuleName;
        if (this.ended || !calc || this.program.hasPublicMember(calc, fn) !== 'proc') return '#Name?';
        const l = rt.moduleName.toLowerCase();
        const stack = this.running.get(l) ?? [];
        this.running.set(l, stack);
        stack.push(rt);
        try { return await this.program.callPublic(calc, fn, []); } finally { stack.splice(stack.lastIndexOf(rt), 1); }
      },
      msgBox: (prompt, buttons, title) => this.msgBox(prompt, buttons, title),
      openRecordset: sql => Promise.resolve(this.currentDb().callMethod('OpenRecordset', [sql])) as Promise<VBObject>,
      loadForm: name => this.loadForm(name),
      prepared: name => fc.prepared.get(name.toLowerCase()),
      closed: rt => {
        const i = this.openForms.indexOf(rt);
        if (i >= 0) this.openForms.splice(i, 1);
        this.formGone(rt);
      },
      opened: rt => { this.allOpen.push(rt); },
      error: e => fc.error(e),
      offset: () => this.openForms.length,
    };
  }

  private formGone(rt: FormRuntime): void {
    this.allOpen = this.allOpen.filter(f => f !== rt && !f.isClosed);
    if (!this.openForms.length) this.maybeEnd();
  }

  /** Closes every open form (saving records; no Cancel). */
  async closeForms(): Promise<void> {
    for (const f of [...this.openForms].reverse()) await f.close(true).catch(() => f.dispose());
  }

  protected override keepsRunning(): boolean { return this.openForms.length > 0; }

  override async start(): Promise<void> {
    const sf = this.ctx.forms?.startForm;
    if (!sf) return super.start();
    try {
      await this.openForm(sf.name, sf.opts);
    } catch (e) {
      this.ctx.forms?.error(e);
    }
    this.maybeEnd();
  }

  override onEnd(): void {
    for (const f of this.openForms.splice(0)) f.dispose();
    this.allOpen = [];
    super.onEnd();
  }

  /** CurrentDb: one Database object per run, on the data controls' shared connection to the .vdb file. */
  currentDb(): DatabaseObject {
    if (!this.currentDbObj) {
      const db = this.db();
      // db_open turns foreign keys on, so the program's changes keep the enforced relationships
      this.currentDbObj = new DatabaseObject(new LazyConnection(() => db.connect(this.ctx.dbPath), this.ctx.dbPath, db), this.ctx.dbName);
    }
    return this.currentDbObj;
  }

  /** Runs one procedure of a standard module (the Run Sub command); the program ends when it returns and no form is open. */
  async runProcedure(moduleName: string, proc: string): Promise<void> {
    if (!this.program.hasProcedure(moduleName, proc)) throw new VBRuntimeError(35, `Sub or Function not defined: ${moduleName}.${proc}`);
    await this.fire(moduleName, proc, []);
  }
}
