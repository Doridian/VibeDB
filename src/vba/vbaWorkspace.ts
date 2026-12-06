// The code side of the open database: its standard modules in VibeBasic code windows, Run Sub, the debugger and the
// Immediate window.
//
// VibeBasic's code windows edit an IdeState's Project, so the workspace keeps one whose modules mirror the .vdb's module
// objects (item id `mod:<object id>`). Edits land in that Project at once; `flush` writes the changed ones back to the file
// (before a run, on Save, when the database closes, and every few seconds). Runs go through VibeBasic's RunController
// with an AccessSession, so break mode, stepping, breakpoints, watches and Edit and Continue work as in VibeBasic.

import type { Backend } from '@vb/backend/backend';
import { IdeState } from '@vb/ide/ideState';
import { openCodeWindow, getCodeWindow, registerCodeActions, type CodeEnv } from '@vb/ide/codeWindow';
import { registerDebugActions, type CodeTarget } from '@vb/ide/debugWindows';
import type { IdeActions } from '@vb/ide/menus';
import { RunController, type RunEntry } from '@vb/ide/runController';
import { newProject } from '@vb/model/controls';
import { listProcedures } from '@vb/model/procedures';
import type { ModuleDef, Project } from '@vb/model/types';
import { InlineFormHost } from '@vb/run/inlineFormHost';
import { messageBox98 } from '@vb/ui98/dialogs';
import type { MenuDef } from '@vb/ui98/menubar';
import { nextName, type VdbFile } from '../db/vdbFile';
import { formModuleName, parseForm, serializeForm } from '../forms/formModel';
import { parseReport, reportModuleName, serializeReport } from '../reports/reportModel';
import type { ReportEvents, ReportObject } from '../reports/reportObject';
import { ensureEventProc, NEW_FORM_MODULE } from '../forms/design/eventProcs';
import { AccessSession, type FormsContext } from './accessSession';
import { prepareFormModule, type PreparedModule } from '../forms/run/formModule';
import type { ShellHooks } from './accessObjects';
import type { OpenFormOptions } from '../forms/run/formRuntime';
import { QueryStore } from '../query/queryStore';
import { SchemaStore } from '../schema/schemaStore';

/** The text of a new module, as the classic database tools start one. */
export const NEW_MODULE_TEXT = 'Option Compare Database\nOption Explicit\n\n';

const AUTOSAVE_MS = 3000;

type ObjKind = 'form' | 'report';
const moduleNameOf = (kind: ObjKind, name: string) => (kind === 'report' ? reportModuleName(name) : formModuleName(name));

export interface Immediate { print(text: string, newline: boolean): void; show(): void; focus(): void }

export interface WorkspaceOptions {
  /** The MDI area: code windows and the running program's forms. */
  mdiHost: HTMLElement;
  backend: Backend;
  immediate?: () => Immediate | null;
  /** Called when the run state or the module list changes (menus, toolbar, Database Window). */
  onChange?: () => void;
  /** A database error while saving (shown to the user). */
  onError?: (e: unknown) => void;
  /** The Locals and Watch panes (View > Locals Window / Watch Window); without them those windows are not available. */
  debug?: { localsHost: HTMLElement; watchHost: HTMLElement; showPane(name: 'locals' | 'watch'): void };
  /** A form's module was written into the form (an open Form Design window keeps that text). */
  onFormCode?: (formName: string, code: string) => void;
  /** The same for a report's module and an open Report Design window. */
  onReportCode?: (reportName: string, code: string) => void;
  /** What the main window does for programs (DoCmd.OpenTable, OpenQuery results, Quit). */
  shell?: ShellHooks;
}

function emptyProject(name: string): Project {
  const p = newProject();
  p.name = name;
  p.title = name;
  p.forms = [];
  p.modules = [];
  p.startupForm = '';
  return p;
}

export class VbaWorkspace {
  readonly ide = new IdeState(emptyProject('VibeDB'));
  /** The code window, debug and run commands (VibeBasic's action names: stepInto, toggleBreakpoint, addWatch ...). */
  readonly actions: IdeActions = {};
  readonly run: RunController;
  private vdb: VdbFile | null = null;
  /** The text last written to (or read from) the file, by item id. */
  private saved = new Map<string, string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly env: CodeEnv;
  /** Debug.Print showed the Immediate window in this run already. */
  private printed = false;
  /** Form and report modules (class modules `Form_<form>` / `Report_<report>`, item id `form:<object id>` /
   *  `report:<object id>`) opened in this session: item id → the object. */
  private formModules = new Map<string, { kind: ObjKind; name: string }>();

  constructor(private readonly o: WorkspaceOptions) {
    this.env = { mdiHost: o.mdiHost, actions: this.actions };
    const doc = o.mdiHost.ownerDocument;
    registerCodeActions(this.ide, this.actions, this.env);
    const imm = () => o.immediate?.() ?? null;
    this.run = new RunController(this.ide, () => new InlineFormHost(o.mdiHost, o.backend), id => openCodeWindow(this.ide, id, this.env), {
      doc,
      readFile: path => o.backend.readBinaryFile(path),
      immediate: {
        print: (t, nl) => {
          const w = imm();
          if (!w) return;
          if (!this.printed) { this.printed = true; w.show(); }   // the output shows without hunting for the window
          w.print(t, nl);
        },
        show: () => imm()?.show(),
        focus: () => imm()?.focus(),
      },
      createSession: (p, host, cb) => {
        const vdb = this.requireDb();
        const forms = this.formsContext(vdb);
        const immediate = this.pendingImmediate ?? undefined;
        this.pendingImmediate = null;
        const task = this.startTask ?? undefined;
        this.startTask = null;
        return new AccessSession(this.withFormModules(p, forms.prepared), host, { ...cb, appName: vdb.name }, {
          dbPath: vdb.path, dbName: vdb.path, forms, ...(o.shell ? { shell: o.shell } : {}), ...(immediate ? { immediate } : {}),
          ...(task ? { task } : {}),
        });
      },
    });
    if (o.debug) {
      const tips = registerDebugActions(this.ide, this.actions, { ...o.debug, run: this.run, code: () => this.codeTarget(), doc });
      this.env.dataTip = tips.dataTip;
    }
    this.registerRunActions();
    this.ide.on('mode', () => o.onChange?.());
  }

  /** A program is running or stopped in break mode. */
  get running(): boolean { return this.ide.mode !== 'design'; }
  get mode(): 'design' | 'run' | 'break' { return this.ide.mode; }
  /** VBA code is executing right now (not idle between events of open forms, not paused in break mode). */
  get executing(): boolean {
    if (this.ide.mode !== 'run') return false;
    const st = this.currentSession?.program.state;
    // no session yet: the program is starting
    return st === undefined || st === 'running';
  }
  /** The running program (the Immediate window evaluates in it), or null. */
  get currentSession(): AccessSession | null { return this.run.session as AccessSession | null; }
  get database(): VdbFile | null { return this.vdb; }
  get modules(): readonly ModuleDef[] { return this.ide.project.modules; }

  /** Shows the modules of `vdb` (closing the windows of the database before). */
  async load(vdb: VdbFile): Promise<void> {
    await this.unload();
    this.vdb = vdb;
    const p = emptyProject(vdb.name);
    for (const m of await vdb.objects('module')) {
      const id = `mod:${m.id}`;
      p.modules.push({ id, name: m.name, code: m.data });
      this.saved.set(id, m.data);
    }
    this.ide.setProject(p, vdb.path);
    this.timer = setInterval(() => { void this.flush().catch(e => this.o.onError?.(e)); }, AUTOSAVE_MS);
    this.o.onChange?.();
  }

  /** Saves, ends a running program and closes every code window. */
  async unload(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.ide.mode === 'run') await this.currentSession?.closeForms().catch(() => {});
    if (this.running) await this.run.endAndWait();
    if (this.vdb) await this.flush().catch(e => this.o.onError?.(e));
    this.vdb = null;
    this.saved.clear();
    this.formModules.clear();
    this.ide.setProject(emptyProject('VibeDB'));
    this.o.onChange?.();
  }

  /** Writes every module whose text changed since it was last saved. */
  async flush(): Promise<void> {
    const vdb = this.vdb;
    if (!vdb) return;
    for (const m of this.ide.project.modules) {
      if (this.saved.get(m.id) === m.code) continue;
      const form = this.formModules.get(m.id);
      if (form !== undefined) await this.writeObjectCode(vdb, form.kind, form.name, m.code);
      else await vdb.saveObject('module', m.name, m.code);
      this.saved.set(m.id, m.code);
    }
  }

  // -- form modules ------------------------------------------------------------------------------------------------

  /** Puts a form or report module's text into the stored object (read-modify-write: the rest of the design stays as stored). */
  private async writeObjectCode(vdb: VdbFile, kind: ObjKind, name: string, code: string): Promise<void> {
    const obj = await vdb.getObject(kind, name);
    if (!obj) return;
    if (kind === 'report') {
      const r = parseReport(obj.data);
      r.code = code;
      if (code.trim()) r.props.HasModule = true;
      await vdb.saveObject('report', name, serializeReport(r));
      this.o.onReportCode?.(name, code);
      return;
    }
    const f = parseForm(obj.data);
    f.code = code;
    if (code.trim()) f.props.HasModule = true;
    await vdb.saveObject('form', name, serializeForm(f));
    this.o.onFormCode?.(name, code);
  }

  private formModuleId(formName: string, kind: ObjKind = 'form'): string | undefined {
    const l = formName.toLowerCase();
    for (const [id, n] of this.formModules) if (n.kind === kind && n.name.toLowerCase() === l) return id;
    return undefined;
  }

  /**
   * Opens the module of the saved form `formName` in a code window. `code` is its text when the module is not open
   * yet (the designer's copy). With `proc`, the handler `Private Sub <name>(<params>)` is made when missing and the
   * cursor goes into it.
   */
  async openFormModule(formName: string, code: string, proc?: { name: string; params: string }, kind: ObjKind = 'form'): Promise<void> {
    const vdb = this.requireDb();
    let id = this.formModuleId(formName, kind);
    if (!id) {
      const obj = await vdb.getObject(kind, formName);
      if (!obj) throw new Error(`The ${kind} '${formName}' does not exist.`);
      id = `${kind}:${obj.id}`;
      const text = code.trim() ? code : NEW_FORM_MODULE;
      this.ide.project.modules.push({ id, name: moduleNameOf(kind, formName), code: text, kind: 'class' });
      this.formModules.set(id, { kind, name: formName });
      this.saved.set(id, code);
      this.ide.emit('project');
    }
    const m = this.ide.project.modules.find(x => x.id === id)!;
    let line = 0;
    if (proc) {
      const r = ensureEventProc(m.code, proc.name, proc.params);
      line = r.line;
      if (r.code !== m.code) {
        const open = getCodeWindow(this.ide, id);
        if (open) open.applyChange(0, open.getSource().length, r.code);
        m.code = r.code;
      }
    }
    const w = openCodeWindow(this.ide, id, this.env);
    if (line) w.gotoLine(line);
  }

  /** The text of a form's module as its code window has it, or null when it was not opened. */
  formModuleCode(formName: string, kind: ObjKind = 'form'): string | null {
    const id = this.formModuleId(formName, kind);
    return id ? this.ide.project.modules.find(m => m.id === id)?.code ?? null : null;
  }

  /** The form was saved (by its designer) with this module text. */
  formModuleSaved(formName: string, code: string, kind: ObjKind = 'form'): void {
    const id = this.formModuleId(formName, kind);
    if (id) this.saved.set(id, code);
  }

  /** The form was renamed: its module becomes Form_<to>. */
  renameFormModule(from: string, to: string, kind: ObjKind = 'form'): void {
    const id = this.formModuleId(from, kind);
    if (!id) return;
    this.formModules.set(id, { kind, name: to });
    const m = this.ide.project.modules.find(x => x.id === id);
    if (m) m.name = moduleNameOf(kind, to);
    getCodeWindow(this.ide, id)?.win.setTitle(`${this.vdb?.name ?? ''} - ${moduleNameOf(kind, to)} (Code)`);
    this.ide.emit('project');
  }

  /** The form was deleted: its module's window closes and the module goes. */
  closeFormModule(formName: string, kind: ObjKind = 'form'): void {
    const id = this.formModuleId(formName, kind);
    if (!id) return;
    getCodeWindow(this.ide, id)?.win.close();
    this.ide.project.modules = this.ide.project.modules.filter(m => m.id !== id);
    this.formModules.delete(id);
    this.saved.delete(id);
    this.ide.emit('project');
  }

  private byName(name: string): ModuleDef | undefined {
    const l = name.toLowerCase();
    return this.ide.project.modules.find(m => m.name.toLowerCase() === l);
  }

  openModule(name: string): void {
    const m = this.byName(name);
    if (m) openCodeWindow(this.ide, m.id, this.env);
  }

  /** Insert > Module: Module1, Module2 ... saved at once and opened. */
  async newModule(): Promise<string> {
    const vdb = this.requireDb();
    const name = nextName('Module', this.ide.project.modules.map(m => m.name));
    await vdb.saveObject('module', name, NEW_MODULE_TEXT);
    const obj = await vdb.getObject('module', name);
    const id = `mod:${obj!.id}`;
    this.ide.project.modules.push({ id, name, code: NEW_MODULE_TEXT });
    this.saved.set(id, NEW_MODULE_TEXT);
    this.ide.emit('project');
    this.o.onChange?.();
    openCodeWindow(this.ide, id, this.env);
    return name;
  }

  async renameModule(from: string, to: string): Promise<void> {
    const vdb = this.requireDb();
    const m = this.byName(from);
    if (!m) return;
    if (this.byName(to) && to.toLowerCase() !== from.toLowerCase()) throw new Error(`A module named '${to}' already exists.`);
    await this.flush();
    await vdb.renameObject('module', m.name, to);
    m.name = to;
    getCodeWindow(this.ide, m.id)?.win.setTitle(`${vdb.name} - ${to} (Code)`);
    this.ide.emit('project');
    this.o.onChange?.();
  }

  async deleteModule(name: string): Promise<void> {
    const vdb = this.requireDb();
    const m = this.byName(name);
    if (!m) return;
    getCodeWindow(this.ide, m.id)?.win.close();
    await vdb.deleteObject('module', m.name);
    this.ide.project.modules = this.ide.project.modules.filter(x => x !== m);
    this.saved.delete(m.id);
    this.ide.emit('project');
    this.o.onChange?.();
  }

  // -- forms --------------------------------------------------------------------------------------------------------

  /** The forms' modules, read when a program starts (they are compiled with it). */
  private preparedForms = new Map<string, PreparedModule>();
  private startForm: { name: string; opts?: OpenFormOptions } | null = null;
  private startAutoExec = false;

  private formsContext(vdb: VdbFile): FormsContext {
    const schema = new SchemaStore(vdb);
    const start = this.startForm ?? undefined;
    this.startForm = null;
    const autoExec = this.startAutoExec;
    this.startAutoExec = false;
    return {
      vdb, schema, queries: new QueryStore(vdb, schema), mdiHost: this.o.mdiHost, prepared: this.preparedForms,
      ...(start ? { startForm: start } : {}),
      ...(autoExec ? { autoExec } : {}),
      error: e => this.o.onError?.(e),
    };
  }

  /** The project a run compiles: the forms' modules (with their calculated controls) and Nz added. */
  private withFormModules(p: Project, prepared: Map<string, PreparedModule>): Project {
    const names = new Set([...prepared.values()].map(m => m.name.toLowerCase()));
    // a form module runs as a form module (its Me is the open form); the code window's item keeps its name, so
    // breakpoints and Edit and Continue reach it
    const forms = [
      ...p.forms.filter(f => !names.has(f.name.toLowerCase())),
      ...[...prepared.values()].flatMap(m => [
        ...(m.source.trim() ? [{ id: `vdbform:${m.name}`, name: m.name, props: {}, controls: [], code: m.source }] : []),
        ...(m.calcName ? [{ id: `vdbcalc:${m.name}`, name: m.calcName, props: {}, controls: [], code: m.calcSource }] : []),
      ]),
    ];
    const modules = p.modules.filter(m => !names.has(m.name.toLowerCase()));
    return { ...p, forms, modules };
  }

  private async loadFormModules(vdb: VdbFile): Promise<void> {
    this.preparedForms = new Map();
    for (const o of await vdb.objects('form')) {
      try {
        const def = parseForm(o.data);
        const m = prepareFormModule(o.name, def, this.formModuleCode(o.name) ?? def.code);
        if (m.source.trim() || m.calcName) this.preparedForms.set(o.name.toLowerCase(), m);
      } catch { /* a form that cannot be read opens with an error later */ }
    }
    // report modules run as form modules too (their Me is the report: AccessSession.reportOfModule)
    for (const o of await vdb.objects('report')) {
      try {
        const def = parseReport(o.data);
        const source = this.formModuleCode(o.name, 'report') ?? def.code;
        if (source.trim()) this.preparedForms.set(`report:${o.name.toLowerCase()}`, { name: reportModuleName(o.name), source, calcName: '', calcSource: '', calcs: new Map() });
      } catch { /* a report that cannot be read fails when it opens */ }
    }
  }

  private startTask: ((s: AccessSession) => Promise<void>) | null = null;

  /**
   * Runs `body` with the events of report `rep` in the program: the running one, or one started for it (with every
   * form's and report's module) that keeps running while the report is open. A report without event procedures, or one
   * opened in break mode, runs no code.
   */
  async withReport(rep: ReportObject, body: (ev: ReportEvents | null) => Promise<boolean>): Promise<boolean> {
    const vdb = this.requireDb();
    const code = this.formModuleCode(rep.name, 'report') ?? rep.def.code;
    if (this.ide.mode === 'break' || !/^\s*(Private\s+|Public\s+)?Sub\b/im.test(code)) return body(null);   // no event procedures
    const s = this.currentSession;
    if (this.ide.mode === 'run' && s && !s.ended) return body(s.reportEvents(rep));
    await this.flush().catch(e => this.o.onError?.(e));
    await this.loadFormModules(vdb);
    this.printed = false;
    let result: { ok: boolean } | { err: unknown } | null = null;
    this.startTask = async ses => {
      try { result = { ok: await body(ses.reportEvents(rep)) }; } catch (e) { result = { err: e }; }
    };
    try {
      await this.run.start(false);
    } finally {
      this.startTask = null;
    }
    const r = result as { ok: boolean } | { err: unknown } | null;
    if (!r) return false;
    if ('err' in r) throw r.err;
    return r.ok;
  }

  /**
   * Opens a form in Form view. Forms run their code in the program: with no program running one starts (its modules and
   * every form's module compiled), and it keeps running while a form is open. In break mode nothing opens.
   */
  async openForm(name: string, opts?: OpenFormOptions): Promise<void> {
    const vdb = this.requireDb();
    if (this.ide.mode === 'break') {
      await messageBox98(this.o.mdiHost.ownerDocument, { prompt: 'The program is in break mode. Continue or reset it to open a form.', title: 'VibeDB', buttons: 48 });
      return;
    }
    const s = this.currentSession;
    if (this.ide.mode === 'run' && s) {
      const obj = this.preparedForms.has(name.toLowerCase()) ? null : await vdb.getObject('form', name);
      if (obj) {
        const m = prepareFormModule(name, parseForm(obj.data));
        if ((m.source.trim() && !s.program.hasModule(m.name)) || (m.calcName && !s.program.hasModule(m.calcName))) {
          await messageBox98(this.o.mdiHost.ownerDocument, { prompt: `The form '${name}' was added after the open forms started; close them to run its code.`, title: 'VibeDB', buttons: 48 });
        }
      }
      await s.openForm(name, opts);
      return;
    }
    await this.flush().catch(e => this.o.onError?.(e));
    await this.loadFormModules(vdb);
    this.printed = false;
    this.startForm = { name, opts };
    await this.run.start(false);
  }

  /** A standard module has a Public Sub or Function AutoExec (the program that runs at startup). */
  hasAutoExec(): boolean {
    return this.ide.project.modules.some(m => m.kind !== 'class' && /^[ \t]*(Public[ \t]+)?(Sub|Function)[ \t]+AutoExec\b/im.test(m.code));
  }

  /**
   * Database startup (Tools > Startup...): a program starts that opens `form` (when given) and then runs AutoExec (when a
   * standard module has one). Nothing happens when neither exists or a program already runs.
   */
  async runStartup(form: string | null): Promise<void> {
    const vdb = this.requireDb();
    const auto = this.hasAutoExec();
    if ((!form && !auto) || this.ide.mode !== 'design') return;
    await this.flush().catch(e => this.o.onError?.(e));
    await this.loadFormModules(vdb);
    this.printed = false;
    this.startForm = form ? { name: form } : null;
    this.startAutoExec = auto;
    await this.run.start(false);
  }

  private pendingImmediate: { line: string; done(result: string): void } | null = null;

  /**
   * An Immediate window line while no program runs: a program starts with the database's modules and forms (so
   * CurrentDb, DoCmd, DLookup and the modules' functions are there), runs the line and keeps running while it opened forms.
   */
  async immediateLine(line: string): Promise<string> {
    const vdb = this.requireDb();
    if (this.ide.mode !== 'design') return this.currentSession?.immediate(line) ?? '';
    await this.flush().catch(e => this.o.onError?.(e));
    await this.loadFormModules(vdb);
    let result = '';
    this.pendingImmediate = { line, done: r => { result = r; } };
    try {
      await this.run.start(false);
    } finally {
      this.pendingImmediate = null;
    }
    return result;
  }

  /** What the Immediate window runs a line in: the running program, or (with a database open) a program started for it. */
  immediateTarget(): { ended: boolean; immediate(line: string): Promise<string> } | null {
    const s = this.currentSession;
    if (s && !s.ended) return s;
    if (!this.vdb) return null;
    return { ended: false, immediate: line => this.immediateLine(line) };
  }

  /** The open forms of the running program. */
  get openForms(): readonly import('../forms/run/formRuntime').FormRuntime[] { return this.currentSession?.openForms ?? []; }

  private requireDb(): VdbFile {
    if (!this.vdb) throw new Error('No database is open.');
    return this.vdb;
  }

  /**
   * Run Sub (F5): the procedure the cursor is in when a module's code window is active; otherwise `Main` of the first
   * module that has one. The procedure must take no arguments. In break mode it continues. Resolves when the program
   * has ended or stopped in break mode.
   */
  async runSub(): Promise<void> {
    if (!this.vdb) return;
    if (this.ide.mode === 'run') {
      // forms are open: the Sub runs in their program (same module state, Forms!, DoCmd)
      const s = this.currentSession, target = this.runTarget();
      if (!s || !target) return;
      await this.run.applyEdits();
      await s.runProcedure(target.module, target.proc).catch(e => this.o.onError?.(e));
      return;
    }
    if (this.ide.mode === 'break') { await this.run.start(false); return; }
    const entry = await this.entryOrExplain();
    if (!entry) return;
    // start resolves when the procedure returns, which waits for every break in it
    const stopped = this.untilStopped();
    await Promise.race([this.run.start(false, undefined, entry).then(() => { if (this.ide.mode === 'design') stopped.cancel(); }), stopped.done]);
  }

  /** Resolves once the program that is starting has ended or stopped in break mode. */
  private untilStopped(): { done: Promise<void>; cancel(): void } {
    let off = () => {}, resolve = () => {};
    const done = new Promise<void>(r => { resolve = r; });
    let ran = false;
    off = this.ide.on('mode', () => {
      const m = this.ide.mode;
      if (m === 'run') ran = true;
      if (m === 'break' || (m === 'design' && ran)) { off(); resolve(); }
    });
    return { done, cancel: () => { off(); resolve(); } };
  }

  /** Run > Reset: ends the running program. */
  stop(): void { this.run.end(); }

  /** The procedure a design-mode run starts with (saved modules first), or null after telling the user why there is none. */
  private async entryOrExplain(): Promise<RunEntry | null> {
    const target = this.runTarget();
    if (!target) {
      await messageBox98(this.o.mdiHost.ownerDocument, { prompt: 'Place the cursor inside a Sub without arguments, or add a Sub Main to a module.', title: 'VibeDB', buttons: 48 });
      return null;
    }
    await this.flush().catch(e => this.o.onError?.(e));
    this.printed = false;
    return { moduleName: target.module, procName: target.proc };
  }

  /** Run and Debug menu commands that start a program begin at the Run Sub procedure. */
  private registerRunActions(): void {
    const a = this.actions, rc = this.run;
    const design = () => this.ide.mode === 'design';
    const startStep = (mode: 'into' | 'over' | 'out') => {
      if (!design()) { rc.step(mode); return; }
      if (mode === 'out' || !this.vdb) return;
      void this.entryOrExplain().then(e => { if (e) rc.step('into', e); });
    };
    a.start = () => { void this.runSub(); };
    a.break = () => rc.breakNow();
    a.end = () => rc.end();
    a.restart = () => { void rc.restart(); };
    a.stepInto = () => startStep('into');
    a.stepOver = () => startStep('over');
    a.stepOut = () => startStep('out');
    a.runToCursor = () => {
      const c = this.codeTarget();
      if (!c || this.ide.mode === 'run') return;
      if (!design()) { rc.runToCursor(c.moduleName, c.line); return; }
      void this.entryOrExplain().then(e => { if (e) rc.runToCursor(c.moduleName, c.line, e); });
    };
  }

  private codeTarget(): CodeTarget | null {
    const v = this.ide.activeView;
    const m = v.kind === 'code' ? this.ide.project.modules.find(x => x.id === v.itemId) : undefined;
    const w = m && getCodeWindow(this.ide, m.id);
    return m && w ? { moduleName: m.name, line: w.getCursorLine(), selection: w.getSelection?.()?.text ?? null, exprAtCursor: w.exprAtCursor?.() ?? null } : null;
  }

  /** The Debug and Run menus of the code windows (the shell puts them in its menu bar). */
  debugMenus(): MenuDef[] {
    const a = this.actions;
    const mode = () => this.ide.mode;
    const hasDb = () => !!this.vdb;
    const inCode = () => this.codeTarget() !== null;
    const canStep = () => hasDb() && mode() !== 'run';
    const act = (name: string) => () => { void a[name]?.(); };
    return [
      {
        label: '&Debug',
        items: [
          { label: 'Step &Into', shortcut: 'F8', action: act('stepInto'), enabled: canStep },
          { label: 'Step &Over', shortcut: 'Shift+F8', action: act('stepOver'), enabled: canStep },
          { label: 'Step O&ut', shortcut: 'Ctrl+Shift+F8', action: act('stepOut'), enabled: () => mode() === 'break' },
          { label: '&Run To Cursor', shortcut: 'Ctrl+F8', action: act('runToCursor'), enabled: () => canStep() && inCode() },
          { separator: true, label: '' },
          { label: '&Add Watch...', action: act('addWatch'), enabled: () => !!a.addWatch },
          { label: '&Edit Watch...', shortcut: 'Ctrl+W', action: act('editWatch'), enabled: () => !!a.editWatch && (this.ide.project.watches?.length ?? 0) > 0 },
          { label: '&Quick Watch...', shortcut: 'Shift+F9', action: act('quickWatch'), enabled: () => !!a.quickWatch && mode() === 'break' && inCode() },
          { separator: true, label: '' },
          { label: '&Toggle Breakpoint', shortcut: 'F9', action: act('toggleBreakpoint'), enabled: inCode },
          { label: '&Clear All Breakpoints', shortcut: 'Ctrl+Shift+F9', action: act('clearAllBreakpoints'), enabled: () => this.ide.hasBreakpoints },
          { separator: true, label: '' },
          { label: 'Set &Next Statement', shortcut: 'Ctrl+F9', action: act('setNextStatement'), enabled: () => mode() === 'break' && inCode() },
          { label: 'Show Ne&xt Statement', action: act('showNextStatement'), enabled: () => mode() === 'break' },
        ],
      },
      {
        label: '&Run',
        items: [
          { label: '&Run Sub', shortcut: 'F5', action: act('start'), enabled: hasDb },
          { label: 'Brea&k', shortcut: 'Ctrl+Break', action: act('break'), enabled: () => mode() === 'run' },
          { label: 'R&eset', action: act('end'), enabled: () => mode() !== 'design' },
          { label: 'Re&start', shortcut: 'Shift+F5', action: act('restart'), enabled: () => mode() !== 'design' },
        ],
      },
    ];
  }

  /** View menu entries for the debug windows (empty without the panes). */
  debugViewItems(): MenuDef['items'] {
    const a = this.actions;
    if (!a.viewLocals) return [];
    return [
      { label: 'Loc&als Window', action: () => { void a.viewLocals?.(); } },
      { label: '&Watch Window', action: () => { void a.viewWatch?.(); } },
      { label: 'Call Stac&k...', shortcut: 'Ctrl+L', action: () => { void a.viewCallStack?.(); }, enabled: () => this.ide.mode === 'break' },
    ];
  }

  private runTarget(): { module: string; proc: string } | null {
    const p = this.ide.project;
    const view = this.ide.activeView;
    if (view.kind === 'code') {
      const m = p.modules.find(x => x.id === view.itemId);
      const win = m && getCodeWindow(this.ide, m.id);
      if (m && win) {
        const line = win.getCursorLine();
        const proc = listProcedures(m.code).find(x => x.line <= line && line <= x.endLine);
        if (proc && proc.kind === 'sub' && !proc.property && takesNoArgs(m.code, proc.line)) return { module: m.name, proc: proc.name };
      }
    }
    for (const m of p.modules) {
      if (m.kind === 'class') continue;
      if (listProcedures(m.code).some(x => x.kind === 'sub' && x.name.toLowerCase() === 'main')) return { module: m.name, proc: 'Main' };
    }
    return null;
  }
}

/** True when the Sub header on 1-based `line` has an empty parameter list. */
function takesNoArgs(code: string, line: number): boolean {
  const text = code.split(/\r?\n/)[line - 1] ?? '';
  const m = /\bSub\s+\w+\s*(\(([^)]*)\))?/i.exec(text);
  return !!m && (m[2] === undefined || m[2].trim() === '');
}
