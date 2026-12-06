// The run session of a VibeDB program: VibeBasic's RunSession plus the database application's global objects: CurrentDb
// (DAO with Jet SQL, TableDefs, QueryDefs, Relations), DoCmd, Forms, Screen, Application, CurrentProject, the open forms,
// and the hidden builtins module (Nz, DLookup and the other domain aggregates, SysCmd) with the classic constants.

import type { VBObject } from '@vb/lang/host';
import { VBRuntimeError } from '@vb/lang/errors';
import { DbConnection, type DbSession } from '@vb/run/data/dbSession';
import { RecordsetObject } from '@vb/run/data/recordset';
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
import { DaoDatabase, type JetContext } from './dao';
import { ReportEvents, type ReportObject } from '../reports/reportObject';
import { builtinsModule, HOST_OBJECT } from './builtins';
import {
  ApplicationObject, CurrentProjectObject, DoCmdObject, FormsObject, HostObject, ReportsObject, ScreenObject, type AccessApp, type ShellHooks,
} from './accessObjects';

/** The database a program runs against. */
export interface AccessContext {
  /** Full path of the .vdb file. */
  dbPath: string;
  /** CurrentDb.Name. */
  dbName: string;
  /** Forms in Form view (absent: the program cannot open forms). */
  forms?: FormsContext;
  /** What the main window does for the program (OpenTable, OpenQuery results, Quit). */
  shell?: ShellHooks;
  /** Run this Immediate window line when the program starts (instead of a procedure or form); `done` gets its output. */
  immediate?: { line: string; done(result: string): void };
  /** Run this when the program starts (instead of a procedure or form); the program keeps running meanwhile. */
  task?: (s: AccessSession) => Promise<void>;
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
  /** Database startup: run the AutoExec procedure of a standard module (after the start form opened). */
  autoExec?: boolean;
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

/** The project with the hidden builtins module (Nz, DLookup ..., unless the database's modules define them). */
function withBuiltins(p: Project): Project {
  const b = builtinsModule(p.modules);
  return b ? { ...p, modules: [...p.modules.filter(m => m.id !== b.id), b] } : p;
}

export class AccessSession extends RunSession implements AccessApp {
  private currentDbObj: DaoDatabase | null = null;
  private conn: LazyConnection | null = null;
  /** The open forms (main forms; subforms belong to theirs). */
  readonly openForms: FormRuntime[] = [];
  /** The form instance whose code runs, by lower-case module name (`Me`). */
  private running = new Map<string, FormRuntime[]>();
  /** Every form whose code runs now, innermost last (DoCmd acts on it). */
  private runStack: FormRuntime[] = [];
  private lastActive: FormRuntime | null = null;
  /** DoCmd.SetWarnings. */
  warnings = true;
  private readonly moduleList: string[];
  private globals = new Map<string, VBObject>();

  constructor(project: Project, formHost: FormHost, cb: SessionCallbacks, readonly ctx: AccessContext) {
    super(withBuiltins(project), formHost, cb, 'ide');
    this.moduleList = project.modules.filter(m => m.kind !== 'class').map(m => m.name);
  }

  get dbPath(): string { return this.ctx.dbPath; }
  get mdiHost(): HTMLElement | null { return this.ctx.forms?.mdiHost ?? null; }
  get shell(): ShellHooks | null { return this.ctx.shell ?? null; }

  /** The global object `name` of the database application (DoCmd, Forms, Screen, Application ...), or undefined. */
  private global(name: string): VBObject | undefined {
    const l = name.toLowerCase();
    const made = this.globals.get(l);
    if (made) return made;
    let o: VBObject | undefined;
    switch (l) {
      case 'currentdb': return this.currentDb();
      case 'docmd': o = new DoCmdObject(this); break;
      case 'forms': o = new FormsObject(this); break;
      case 'reports': o = new ReportsObject(this); break;
      case 'screen': o = new ScreenObject(this); break;
      case 'currentproject': o = new CurrentProjectObject(this); break;
      case 'application': o = new ApplicationObject(this, n => this.global(n)); break;
      case HOST_OBJECT.toLowerCase(): o = new HostObject(this); break;
    }
    if (o) this.globals.set(l, o);
    return o;
  }

  override resolveName(moduleName: string, name: string): VBObject | undefined {
    const rep = this.reportOfModule(moduleName);
    if (rep) {
      if (name.toLowerCase() === 'me') return rep;
      const c = rep.ctl(name);
      if (c) return c;
    }
    const form = this.formOfModule(moduleName);
    if (form) {
      if (name.toLowerCase() === 'me') return form.obj;
      const c = form.ctl(name);
      if (c) return c.obj;
    }
    return this.global(name) ?? super.resolveName(moduleName, name);
  }

  vbScreen(): VBObject | undefined { return super.resolveName('', 'Screen'); }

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

  /** Reports whose event code runs in this program (open, or being laid out). */
  readonly openReports: ReportObject[] = [];
  private runningReports: ReportObject[] = [];
  /** Work the program was started for (a report opened from the Database Window); it keeps running meanwhile. */
  private holds = 0;

  private reportOfModule(moduleName: string): ReportObject | undefined {
    const l = moduleName.toLowerCase();
    for (let i = this.runningReports.length - 1; i >= 0; i--) if (this.runningReports[i].moduleName.toLowerCase() === l) return this.runningReports[i];
    for (let i = this.openReports.length - 1; i >= 0; i--) if (this.openReports[i].moduleName.toLowerCase() === l) return this.openReports[i];
    return undefined;
  }

  /** The events of report `rep` in this program; the program keeps running until `done` (the report closed). */
  reportEvents(rep: ReportObject): ReportEvents {
    this.openReports.push(rep);
    let gone = false;
    return new ReportEvents(rep,
      async (proc, args) => {
        this.runningReports.push(rep);
        try { await this.fire(rep.moduleName, proc, args); } finally { this.runningReports.splice(this.runningReports.lastIndexOf(rep), 1); }
      },
      proc => !this.ended && this.program.hasProcedure(rep.moduleName, proc),
      () => {
        if (gone) return;
        gone = true;
        const i = this.openReports.indexOf(rep);
        if (i >= 0) this.openReports.splice(i, 1);
        this.maybeEnd();
      });
  }

  /** DoCmd.CancelEvent: the innermost running event that can be cancelled (error 2046 when there is none). */
  cancelEvent(): void {
    for (let i = this.runStack.length - 1; i >= 0; i--) if (this.runStack[i].cancelEvent()) return;
    throw new VBRuntimeError(2046, "The command or action 'CancelEvent' isn't available now.");
  }

  currentForm(): FormRuntime | undefined {
    for (let i = this.runStack.length - 1; i >= 0; i--) {
      let f: FormRuntime | null = this.runStack[i];
      while (f?.parent) f = f.parent;   // DoCmd acts on the main form of a subform's code
      if (f && !f.isClosed) return f;
    }
    return this.screenForm();
  }

  screenForm(): FormRuntime | undefined {
    const a = this.lastActive;
    if (a && !a.isClosed && a.visible && this.openForms.includes(a)) return a;
    for (let i = this.openForms.length - 1; i >= 0; i--) if (this.openForms[i].visible) return this.openForms[i];
    return undefined;
  }

  async formNames(): Promise<string[]> {
    const vdb = this.ctx.forms?.vdb;
    return vdb ? (await vdb.objects('form')).map(o => o.name) : [];
  }

  moduleNames(): string[] { return this.moduleList; }

  /** Opens a form of the database in Form view. Resolves when it is open (Form_Open may cancel: then null). */
  async openForm(name: string, opts?: OpenFormOptions): Promise<FormRuntime | null> {
    const fc = this.ctx.forms;
    if (!fc) throw new VBRuntimeError(2102, `The form name '${name}' is misspelled or refers to a form that doesn't exist.`);
    const existing = this.openForms.find(f => f.name.toLowerCase() === name.toLowerCase() && !f.isClosed);
    if (existing) { existing.focusForm(); return existing; }
    const def = await this.loadForm(name);
    if (!def) throw new VBRuntimeError(2102, `The form name '${name}' is misspelled or refers to a form that doesn't exist.`);
    const rt = new FormRuntime(name, def, this.formEnv(fc), null, null, opts ?? {});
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

  /** Runs `fn` with `rt` as the form whose code runs (Me, DoCmd's default form). */
  private async asForm<T>(rt: FormRuntime, fn: () => Promise<T>): Promise<T> {
    const l = rt.moduleName.toLowerCase();
    const stack = this.running.get(l) ?? [];
    this.running.set(l, stack);
    stack.push(rt);
    this.runStack.push(rt);
    try { return await fn(); } finally {
      stack.splice(stack.lastIndexOf(rt), 1);
      this.runStack.splice(this.runStack.lastIndexOf(rt), 1);
    }
  }

  private formEnv(fc: FormsContext): FormEnv {
    return {
      vdb: fc.vdb, schema: fc.schema, queries: fc.queries, mdiHost: fc.mdiHost,
      fire: (rt, proc, args: VBRef[]) => this.asForm(rt, () => this.fire(rt.moduleName, proc, args)),
      hasProc: (rt, proc) => !this.ended && this.program.hasProcedure(rt.moduleName, proc),
      call: async (rt, fn): Promise<VBValue> => {
        const calc = rt.calcModuleName;
        if (this.ended || !calc || this.program.hasPublicMember(calc, fn) !== 'proc') return '#Name?';
        return this.asForm(rt, () => this.program.callPublic(calc, fn, []));
      },
      msgBox: (prompt, buttons, title) => this.msgBox(prompt, buttons, title),
      // Me.RecordsetClone: SQLite SQL made by the form runtime (not Jet)
      openRecordset: sql => RecordsetObject.open(this.connection(), sql, { flavor: 'dao' }),
      loadForm: name => this.loadForm(name),
      prepared: name => fc.prepared.get(name.toLowerCase()),
      closed: rt => {
        const i = this.openForms.indexOf(rt);
        if (i >= 0) this.openForms.splice(i, 1);
        if (this.lastActive === rt) this.lastActive = null;
        this.formGone(rt);
      },
      opened: rt => { this.allOpen.push(rt); },
      error: e => fc.error(e),
      offset: () => this.openForms.length,
      activated: rt => { if (!rt.parent) this.lastActive = rt; },
      warnings: () => this.warnings,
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

  /** An Immediate window line: the program does not end under it (a report it opens may close again at once). */
  override async immediate(text: string): Promise<string> {
    this.holds++;
    try { return await super.immediate(text); } finally { this.holds--; if (!this.holds) this.maybeEnd(); }
  }

  protected override keepsRunning(): boolean { return this.openForms.length > 0 || this.openReports.length > 0 || this.holds > 0; }

  override async start(): Promise<void> {
    const imm = this.ctx.immediate;
    if (imm) {
      let out = '';
      try { out = await this.immediate(imm.line); } catch (e) { out = `Error: ${e instanceof Error ? e.message : String(e)}`; }
      imm.done(out);
      this.maybeEnd();
      return;
    }
    const task = this.ctx.task;
    if (task) {
      this.holds++;
      try { await task(this); } catch (e) { this.ctx.forms?.error(e); } finally { this.holds--; }
      this.maybeEnd();
      return;
    }
    const sf = this.ctx.forms?.startForm, auto = this.ctx.forms?.autoExec;
    if (!sf && !auto) return super.start();
    try {
      if (sf) await this.openForm(sf.name, sf.opts);
      if (auto) await this.runAutoExec();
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

  /** The program's connection to the .vdb file (the data controls' shared one), opened on first use. */
  private connection(): LazyConnection {
    if (!this.conn) {
      const db = this.db();
      // db_open turns foreign keys on, so the program's changes keep the enforced relationships
      this.conn = new LazyConnection(() => db.connect(this.ctx.dbPath), this.ctx.dbPath, db);
    }
    return this.conn;
  }

  jet(): JetContext {
    const f = this.ctx.forms;
    return { conn: this.connection(), ...(f ? { vdb: f.vdb, schema: f.schema, queries: f.queries } : {}) };
  }

  /** CurrentDb: one Database object per run. */
  currentDb(): DaoDatabase {
    return this.currentDbObj ??= new DaoDatabase(this.jet(), this.ctx.dbName);
  }
  currentDbObject(): VBObject { return this.currentDb(); }

  /** The standard module with a Public Sub or Function AutoExec, if any. */
  private autoExecModule(): string | undefined {
    return this.moduleList.find(m => this.program.hasPublicMember(m, 'AutoExec') === 'proc');
  }

  /** AutoExec: runs after the startup form is open (errors show like any program's). */
  private async runAutoExec(): Promise<void> {
    const m = this.autoExecModule();
    if (m) await this.program.callPublic(m, 'AutoExec', []);
  }

  /** Application.Run: a Public Sub or Function of a standard module by name (`Name` or `Module.Name`). */
  async runProcedureByName(name: string, args: VBValue[]): Promise<VBValue> {
    const dot = name.indexOf('.');
    const only = dot > 0 ? this.moduleList.find(m => m.toLowerCase() === name.slice(0, dot).toLowerCase()) : undefined;
    const proc = only ? name.slice(dot + 1) : name;
    for (const m of only ? [only] : this.moduleList) {
      if (this.program.hasPublicMember(m, proc) === 'proc') return this.program.callPublic(m, proc, args);
    }
    throw new VBRuntimeError(2517, `VibeDB can't find the procedure '${name}'.`);
  }

  /** Runs one procedure of a standard module (the Run Sub command); the program ends when it returns and no form is open. */
  async runProcedure(moduleName: string, proc: string): Promise<void> {
    if (!this.program.hasProcedure(moduleName, proc)) throw new VBRuntimeError(35, `Sub or Function not defined: ${moduleName}.${proc}`);
    await this.fire(moduleName, proc, []);
  }
}
