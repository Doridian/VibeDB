// The database application's global objects for VBA: DoCmd, Forms, Screen, Application, CurrentProject (AllForms ...) and
// VibeDBHost (behind the Nz / DLookup / SysCmd wrappers of builtins.ts). They act on the running AccessSession through
// `AccessApp`.

import type { VBObject } from '@vb/lang/host';
import { VBRuntimeError } from '@vb/lang/errors';
import { Empty, EmptyT, Null, NullT, isObject, toBool, toNumber, toStr, type VBValue } from '@vb/lang/values';
import type { DbValue } from '@vb/backend/backend';
import type { FormRuntime, OpenFormOptions } from '../forms/run/formRuntime';
import { runQuery } from '../query/queryRunner';
import type { ColumnLooks } from '../query/resultColumns';
import { DaoCollection, executeJet, prepareJet, type JetContext } from './dao';
import { domainAggregate } from './builtins';

const lc = (s: string) => s.toLowerCase();
const given = (v: VBValue | undefined): v is VBValue => v !== undefined && !(v instanceof EmptyT);
const plain = (v: VBValue): VBValue => (isObject(v) && v.defaultMember !== undefined ? v.getMember(v.defaultMember, []) : v);
const str = (v: VBValue | undefined): string => (v === undefined || v instanceof EmptyT || v instanceof NullT ? '' : toStr(plain(v)));
const num = (v: VBValue | undefined, d: number): number => (given(v) ? toNumber(plain(v)) : d);
/** A plain JS error "n|message" (as the form runtime throws them) as a VB error. */
function vbError(e: unknown): VBRuntimeError {
  if (e instanceof VBRuntimeError) return e;
  const m = /^(-?\d+)\|([\s\S]*)$/.exec(e instanceof Error ? e.message : String(e));
  return m ? new VBRuntimeError(Number(m[1]), m[2]) : new VBRuntimeError(2501, e instanceof Error ? e.message : String(e));
}
const wrap = <T>(p: Promise<T>): Promise<T> => p.catch(e => { throw vbError(e); });

const NO_UNDO = "Once you click Yes, you can't use the Undo command to reverse the changes.";
const plural = (n: number) => `${n} row${n === 1 ? '' : 's'}`;

/** What the main window does for a program (absent in headless runs). */
export interface ShellHooks {
  /** DoCmd.OpenTable: the table's datasheet. */
  openTable(name: string): Promise<void>;
  /** DoCmd.OpenQuery on a select query: a result datasheet. */
  showResults(title: string, sql: string, params: DbValue[], columns?: ColumnLooks): Promise<void>;
  /** "Enter Parameter Value"; null when cancelled. */
  askParameter(name: string): Promise<string | null>;
  /** DoCmd.SelectObject ..., True: brings the Database Window to the front (also when it is hidden). */
  showDatabaseWindow?(): void;
  /** Data changed by an action query (open datasheets read again). */
  dataChanged?(): void;
  /** DoCmd.Quit / Application.Quit: closes the database (and the app). */
  quit(): void;
  /** DoCmd.OpenReport: Print Preview, print at once ('normal') or Design; false when Open/NoData cancelled it. */
  openReport?(name: string, view: 'preview' | 'normal' | 'design', opts: { where?: string; openArgs?: VBValue; windowMode?: number }): Promise<boolean>;
  /** DoCmd.Close acReport. */
  closeReport?(name: string): Promise<void>;
  /** The reports open in Print Preview (Reports!), each with its Name. */
  openReports?(): (VBObject & { readonly name: string })[];
  /** DoCmd.OutputTo acOutputReport: the report as a PDF file. */
  outputReport?(name: string, path: string): Promise<void>;
}

/** The running program as the global objects see it (AccessSession). */
export interface AccessApp {
  jet(): JetContext;
  readonly openForms: readonly FormRuntime[];
  openForm(name: string, opts?: OpenFormOptions): Promise<FormRuntime | null>;
  /** The form a DoCmd verb without a form name acts on: the one whose code runs, else the active window's. */
  currentForm(): FormRuntime | undefined;
  /** DoCmd.CancelEvent. */
  cancelEvent(): void;
  /** Application.Run: a Public Sub or Function of a standard module by name (`Name` or `Module.Name`). */
  runProcedureByName(name: string, args: VBValue[]): Promise<VBValue>;
  /** Screen.ActiveForm: the active form window. */
  screenForm(): FormRuntime | undefined;
  formNames(): Promise<string[]>;
  moduleNames(): string[];
  msgBox(prompt: string, buttons: number, title: string): Promise<number>;
  beep(): void;
  currentDbObject(): VBObject;
  readonly dbPath: string;
  readonly mdiHost: HTMLElement | null;
  readonly shell: ShellHooks | null;
  warnings: boolean;
  /** VibeBasic's own Screen (MousePointer). */
  vbScreen(): VBObject | undefined;
}

function findForm(app: AccessApp, name: string): FormRuntime {
  const f = app.openForms.find(x => lc(x.name) === lc(name) && !x.isClosed);
  if (!f) throw new VBRuntimeError(2450, `VibeDB can't find the form '${name}' referred to in a macro expression or Visual Basic code.`);
  return f;
}

function targetForm(app: AccessApp, type: VBValue | undefined, name: VBValue | undefined): FormRuntime {
  const n = str(name);
  if (n && (!given(type) || num(type, 2) === 2 || num(type, 2) === -1)) return findForm(app, n);
  const f = app.currentForm();
  if (!f) throw new VBRuntimeError(2046, 'The command or action isn\'t available now.');
  return f;
}

// ---------------------------------------------------------------------------------------------------------------------

export class DoCmdObject implements VBObject {
  readonly vbTypeName = 'DoCmd';
  constructor(private readonly app: AccessApp) {}

  hasMember(): boolean { return false; }
  getMember(name: string, args: VBValue[]): VBValue { return this.callMethod(name, args) as VBValue; }
  setMember(): void { throw new VBRuntimeError(438); }

  paramNames(name: string): readonly string[] | undefined {
    switch (lc(name)) {
      case 'openform': return ['FormName', 'View', 'FilterName', 'WhereCondition', 'DataMode', 'WindowMode', 'OpenArgs'];
      case 'close': return ['ObjectType', 'ObjectName', 'Save'];
      case 'openreport': return ['ReportName', 'View', 'FilterName', 'WhereCondition', 'WindowMode', 'OpenArgs'];
      case 'outputto': return ['ObjectType', 'ObjectName', 'OutputFormat', 'OutputFile', 'AutoStart', 'TemplateFile', 'Encoding'];
      case 'gotorecord': return ['ObjectType', 'ObjectName', 'Record', 'Offset'];
      case 'findrecord': return ['FindWhat', 'Match', 'MatchCase', 'Search', 'SearchAsFormatted', 'OnlyCurrentField', 'FindFirst'];
      case 'applyfilter': return ['FilterName', 'WhereCondition'];
      case 'openquery': return ['QueryName', 'View', 'DataMode'];
      case 'opentable': return ['TableName', 'View', 'DataMode'];
      case 'runsql': return ['SQLStatement', 'UseTransaction'];
    }
    return undefined;
  }

  callMethod(name: string, a: VBValue[]): VBValue | Promise<VBValue> {
    const app = this.app;
    switch (lc(name)) {
      case 'openform': return wrap(this.openForm(a));
      case 'close': return wrap(this.close(a));
      case 'openreport': return wrap(this.openReport(a));
      case 'outputto': return wrap(this.outputTo(a));
      case 'openquery': return wrap(this.openQuery(str(a[0])));
      case 'opentable': {
        if (!app.shell) throw new VBRuntimeError(2046, 'The command or action \'OpenTable\' isn\'t available now.');
        return app.shell.openTable(str(a[0])).then(() => Empty);
      }
      case 'runsql': return wrap(this.runSql(str(a[0])));
      case 'setwarnings': app.warnings = toBool(plain(a[0] ?? true)); return Empty;
      case 'gotorecord': return wrap(targetForm(app, a[0], a[1]).goToRecord(num(a[2], 1), num(a[3], 1)).then(() => Empty));
      case 'findrecord': {
        const f = targetForm(app, undefined, undefined);
        return wrap(f.findRecord(str(a[0]), num(a[1], 1), given(a[2]) && toBool(plain(a[2])), num(a[5], -1) === -1, !given(a[6]) || toBool(plain(a[6]))).then(() => Empty));
      }
      case 'applyfilter': {
        const f = targetForm(app, undefined, undefined);
        const where = str(a[1]) || str(a[0]);
        return wrap(f.applyFilter(where).then(() => Empty));
      }
      case 'showallrecords': return wrap(targetForm(app, undefined, undefined).applyFilter(null).then(() => Empty));
      case 'requery': {
        const f = targetForm(app, undefined, undefined);
        const c = str(a[0]);
        if (!c) return wrap(f.requery().then(() => Empty));
        return Promise.resolve(f.obj.getMember('Controls', [c])).then(o => (o as VBObject).callMethod('Requery', []));
      }
      case 'save': return Empty;   // designs are saved by their designers; in Form view there is nothing to save
      case 'beep': app.beep(); return Empty;
      case 'hourglass': {
        const host = app.mdiHost;
        if (host) host.ownerDocument.body.style.cursor = toBool(plain(a[0] ?? true)) ? 'wait' : '';
        return Empty;
      }
      case 'echo': return Empty;
      case 'maximize': case 'minimize': case 'restore': this.size(lc(name) as 'maximize' | 'minimize' | 'restore'); return Empty;
      case 'selectobject': {
        if (given(a[2]) && toBool(plain(a[2]))) { app.shell?.showDatabaseWindow?.(); return Empty; }   // InDatabaseWindow
        if (num(a[0], 2) === 2 && str(a[1])) findForm(app, str(a[1])).focusForm();
        return Empty;
      }
      case 'runcommand': return wrap(this.runCommand(num(a[0], 0)));
      case 'cancelevent': app.cancelEvent(); return Empty;
      case 'quit': {
        if (!app.shell) throw new VBRuntimeError(2046, 'The command or action \'Quit\' isn\'t available now.');
        const s = app.shell;
        setTimeout(() => s.quit(), 0);
        return Empty;
      }
      case 'gotocontrol': {
        const f = targetForm(app, undefined, undefined);
        return Promise.resolve(f.obj.getMember('Controls', [str(a[0])])).then(o => (o as VBObject).callMethod('SetFocus', []));
      }
    }
    throw new VBRuntimeError(438);
  }

  private async openForm(a: VBValue[]): Promise<VBValue> {
    const name = str(a[0]);
    if (!name) throw new VBRuntimeError(2494, 'The action or method requires a Form Name argument.');
    const view = num(a[1], 0);
    const where = str(a[3]);
    const dataMode = num(a[4], -1);
    const windowMode = num(a[5], 0);
    const opts: OpenFormOptions = {
      ...(view === 3 ? { view: 'datasheet' as const } : {}),
      ...(where ? { where } : {}),
      ...(dataMode === 0 ? { dataMode: 'add' as const } : dataMode === 1 ? { dataMode: 'edit' as const } : dataMode === 2 ? { dataMode: 'readOnly' as const } : {}),
      windowMode: windowMode === 3 ? 'dialog' : windowMode === 1 ? 'hidden' : windowMode === 2 ? 'icon' : 'normal',
      ...(given(a[6]) ? { openArgs: plain(a[6]) } : {}),
    };
    const open = this.app.openForms.find(f => lc(f.name) === lc(name) && !f.isClosed);
    let rt: FormRuntime | null;
    if (open) {
      rt = open;
      if (windowMode !== 1) rt.focusForm();
      if (where) await rt.applyFilter(where);
    } else {
      rt = await this.app.openForm(name, opts);
    }
    if (!rt) throw new VBRuntimeError(2501, 'The OpenForm action was canceled.');
    if (windowMode === 2) this.size('minimize', rt);
    if (windowMode === 3) await rt.whenHiddenOrClosed();
    return Empty;
  }

  private shellFor(what: string): ShellHooks {
    const s = this.app.shell;
    if (!s?.openReport) throw new VBRuntimeError(2046, `The command or action '${what}' isn't available now.`);
    return s;
  }

  private async openReport(a: VBValue[]): Promise<VBValue> {
    const name = str(a[0]);
    if (!name) throw new VBRuntimeError(2497, 'The action or method requires a Report Name argument.');
    const view = num(a[1], 0);
    const where = str(a[3]);
    const ok = await this.shellFor('OpenReport').openReport!(name, view === 1 ? 'design' : view === 0 ? 'normal' : 'preview', {
      ...(where ? { where } : {}), ...(given(a[5]) ? { openArgs: plain(a[5]) } : {}), windowMode: num(a[4], 0),
    });
    if (!ok) throw new VBRuntimeError(2501, 'The OpenReport action was canceled.');
    return Empty;
  }

  /** DoCmd.OutputTo acOutputReport, "Name", acFormatPDF, "file.pdf" (other objects and formats are not supported). */
  private async outputTo(a: VBValue[]): Promise<VBValue> {
    const s = this.shellFor('OutputTo');
    const fmt = str(a[2]);
    if (num(a[0], 3) !== 3 || !s.outputReport || (fmt && !/pdf/i.test(fmt))) throw new VBRuntimeError(2282, 'The formats that enable you to output data as a Microsoft Excel, rich-text format, MS-DOS text, or HTML file are missing; only reports as PDF are supported.');
    const path = str(a[3]);
    if (!path) throw new VBRuntimeError(2046, "The command or action 'OutputTo' needs an output file.");
    await s.outputReport(str(a[1]), path);
    return Empty;
  }

  private async close(a: VBValue[]): Promise<VBValue> {
    const type = num(a[0], -1);
    const name = str(a[1]);
    if (type === 3) { if (name) await this.app.shell?.closeReport?.(name); return Empty; }
    if (type !== -1 && type !== 2) return Empty;   // tables and queries: their windows are the user's
    const f = name ? this.app.openForms.find(x => lc(x.name) === lc(name) && !x.isClosed) : this.app.currentForm();
    if (!f) return Empty;   // closing a form that is not open does nothing
    await f.close(false);
    return Empty;
  }

  /** A saved query: select → result datasheet (shell); action → runs, with the confirmations unless SetWarnings False. */
  private async openQuery(name: string): Promise<VBValue> {
    const ctx = this.app.jet();
    const { vdb, schema, queries } = ctx;
    if (!vdb || !schema || !queries) throw new VBRuntimeError(2046, 'The command or action \'OpenQuery\' isn\'t available now.');
    const q = await queries.get(name);
    if (!q) throw new VBRuntimeError(7874, `VibeDB can't find the object '${name}'.`);
    const shell = this.app.shell;
    const outcome = await runQuery({ vdb, schema, queries }, q.sql, q.name, {
      askParameter: async p => (shell ? shell.askParameter(p) : null),
      confirm: async m => !this.app.warnings || (await this.app.msgBox(m, 4 + 48, 'VibeDB')) === 6,
      showResults: async (title, sql, params, columns) => {
        if (!shell) throw new VBRuntimeError(2046, 'The command or action \'OpenQuery\' isn\'t available now.');
        await shell.showResults(title, sql, params, columns);
      },
    });
    if (outcome === 'cancelled') throw new VBRuntimeError(2501, 'The OpenQuery action was canceled.');
    if (outcome === 'done') shell?.dataChanged?.();
    return Empty;
  }

  /** DoCmd.RunSQL: an action statement in a transaction; with warnings on, the user may say No (error 2501). */
  private async runSql(jet: string): Promise<VBValue> {
    const ctx = this.app.jet();
    const p = await prepareJet(ctx, jet);
    const kind = p.t.kind;
    if (kind === 'select' || kind === 'union' || kind === 'crosstab') throw new VBRuntimeError(2342, 'A RunSQL action requires an argument consisting of an SQL statement.');
    if (p.params.length) throw new VBRuntimeError(3061, `Too few parameters. Expected ${p.params.length}.`);
    const conn = ctx.conn;
    await conn.transaction('begin');
    let ok = false;
    try {
      const n = await executeJet(ctx, p, [], { replace: true });
      if (this.app.warnings) {
        const what = kind === 'append' ? `append ${plural(n)}` : kind === 'update' ? `update ${plural(n)}` : kind === 'maketable' ? `paste ${plural(n)} into a new table` : `delete ${plural(n)} from the specified table`;
        const verb = kind === 'append' ? 'append the selected rows' : kind === 'update' ? 'update these records' : kind === 'maketable' ? 'create a new table with the selected records' : 'delete the selected records';
        ok = (await this.app.msgBox(`You are about to ${what}.\n\n${NO_UNDO}\nAre you sure you want to ${verb}?`, 4 + 48, 'VibeDB')) === 6;
      } else ok = true;
    } finally {
      await conn.transaction(ok ? 'commit' : 'rollback').catch(() => 0);
    }
    if (!ok) throw new VBRuntimeError(2501, 'The RunSQL action was canceled.');
    this.app.shell?.dataChanged?.();
    return Empty;
  }

  private async runCommand(cmd: number): Promise<VBValue> {
    const f = this.app.currentForm();
    const need = (): FormRuntime => {
      if (!f) throw new VBRuntimeError(2046, 'The command or action isn\'t available now.');
      return f;
    };
    switch (cmd) {
      case 97: await need().saveFromCode(); break;                      // acCmdSaveRecord
      case 292: need().undoRecord(); break;                             // acCmdUndo
      case 223: if (!(await need().deleteRecord())) throw new VBRuntimeError(2501, 'The RunCommand action was canceled.'); break;
      case 28: await need().goToRecord(5, 1); break;                    // acCmdRecordsGoToNew
      case 27: await need().goToRecord(1, 1); break;
      case 26: await need().goToRecord(0, 1); break;
      case 25: await need().goToRecord(2, 1); break;
      case 24: await need().goToRecord(3, 1); break;
      case 18: await need().refresh(); break;                           // acCmdRefresh
      case 58: await need().close(false); break;                        // acCmdClose
      case 144: await need().applyFilter(null); break;                  // acCmdRemoveFilterSort
      case 109: break;                                                  // acCmdSelectRecord
      default: throw new VBRuntimeError(2046, 'The command or action isn\'t available now.');
    }
    return Empty;
  }

  /** Maximize / Minimize / Restore the active form's window inside the MDI area. */
  private size(how: 'maximize' | 'minimize' | 'restore', f = this.app.screenForm()): void {
    f?.setWindowState(how);
  }
}

// ---------------------------------------------------------------------------------------------------------------------

/** Forms: the open forms (Forms!Customers, Forms("Customers"), Forms(0), Forms.Count, For Each). */
export class FormsObject implements VBObject {
  readonly vbTypeName = 'Forms';
  readonly defaultMember = 'Item';
  constructor(private readonly app: AccessApp) {}
  private list(): FormRuntime[] { return this.app.openForms.filter(f => !f.isClosed); }
  hasMember(name: string): boolean { return lc(name) === 'count' || lc(name) === 'item'; }
  getMember(name: string, args: VBValue[]): VBValue {
    if (lc(name) === 'count') return this.list().length;
    if (lc(name) === 'item') {
      if (!args.length) throw new VBRuntimeError(450);
      const k = plain(args[0]);
      if (typeof k === 'string') return findForm(this.app, k).obj;
      const i = toNumber(k);
      const f = this.list()[i];
      if (!f) throw new VBRuntimeError(2456, 'The number you used to refer to the form is invalid.');
      return f.obj;
    }
    // Forms.Customers
    return findForm(this.app, name).obj;
  }
  setMember(): void { throw new VBRuntimeError(438); }
  callMethod(name: string, args: VBValue[]): VBValue { return this.getMember(name, args); }
  items(): VBObject[] { return this.list().map(f => f.obj); }
}

/** Reports: the reports open in Print Preview (Reports!Invoice, Reports("Invoice"), Reports(0), Reports.Count, For Each). */
export class ReportsObject implements VBObject {
  readonly vbTypeName = 'Reports';
  readonly defaultMember = 'Item';
  constructor(private readonly app: AccessApp) {}
  private list() { return this.app.shell?.openReports?.() ?? []; }
  private find(name: string): VBObject {
    const r = this.list().find(x => lc(x.name) === lc(name));
    if (!r) throw new VBRuntimeError(2451, `The report name '${name}' you entered is misspelled or refers to a report that isn't open or doesn't exist.`);
    return r;
  }
  hasMember(name: string): boolean { return lc(name) === 'count' || lc(name) === 'item'; }
  getMember(name: string, args: VBValue[]): VBValue {
    if (lc(name) === 'count') return this.list().length;
    if (lc(name) === 'item') {
      if (!args.length) throw new VBRuntimeError(450);
      const k = plain(args[0]);
      if (typeof k === 'string') return this.find(k);
      const r = this.list()[toNumber(k)];
      if (!r) throw new VBRuntimeError(2457, 'The number you used to refer to the report is invalid.');
      return r;
    }
    return this.find(name);
  }
  setMember(): void { throw new VBRuntimeError(438); }
  callMethod(name: string, args: VBValue[]): VBValue { return this.getMember(name, args); }
  items(): VBObject[] { return this.list(); }
}

/** Screen: ActiveForm, ActiveControl; the rest (MousePointer) is VibeBasic's Screen. */
export class ScreenObject implements VBObject {
  readonly vbTypeName = 'Screen';
  constructor(private readonly app: AccessApp) {}
  hasMember(name: string): boolean {
    const l = lc(name);
    return l === 'activeform' || l === 'activecontrol' || l === 'previouscontrol' || !!this.app.vbScreen()?.hasMember(name);
  }
  getMember(name: string, args: VBValue[]): VBValue {
    switch (lc(name)) {
      case 'activeform': {
        const f = this.app.screenForm();
        if (!f) throw new VBRuntimeError(2475, 'You entered an expression that requires a form to be the active window.');
        return f.obj;
      }
      case 'activecontrol': case 'previouscontrol': {
        const f = this.app.screenForm();
        const c = f?.activeCtl;
        if (!c) throw new VBRuntimeError(2474, 'The expression you entered requires the control to be in the active window.');
        return c.obj;
      }
    }
    const s = this.app.vbScreen();
    if (!s) throw new VBRuntimeError(438);
    return s.getMember(name, args);
  }
  setMember(name: string, args: VBValue[], value: VBValue): void | Promise<void> {
    const s = this.app.vbScreen();
    if (!s) throw new VBRuntimeError(438);
    return s.setMember(name, args, value);
  }
  callMethod(name: string, args: VBValue[]): VBValue | Promise<VBValue> {
    const s = this.app.vbScreen();
    if (!s) throw new VBRuntimeError(438);
    return s.callMethod(name, args);
  }
}

/** An entry of CurrentProject.AllForms / AllModules. */
class AccessObjectObj implements VBObject {
  readonly vbTypeName = 'AccessObject';
  readonly defaultMember = 'Name';
  constructor(private readonly name: string, private readonly type: number, private readonly loaded: () => boolean) {}
  hasMember(name: string): boolean { return ['name', 'isloaded', 'type', 'fullname', 'currentview'].includes(lc(name)); }
  getMember(name: string): VBValue {
    switch (lc(name)) {
      case 'name': case 'fullname': return this.name;
      case 'isloaded': return this.loaded();
      case 'type': return this.type;
      case 'currentview': return this.loaded() ? 1 : 0;
    }
    throw new VBRuntimeError(438);
  }
  setMember(): void { throw new VBRuntimeError(438); }
  callMethod(name: string): VBValue { return this.getMember(name); }
}

export class CurrentProjectObject implements VBObject {
  readonly vbTypeName = 'CurrentProject';
  constructor(private readonly app: AccessApp) {}
  hasMember(name: string): boolean { return ['name', 'path', 'fullname', 'isconnected', 'allmodules', 'allreports', 'allmacros'].includes(lc(name)); }
  getMember(name: string, args: VBValue[]): VBValue {
    const p = this.app.dbPath;
    const cut = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
    switch (lc(name)) {
      case 'name': return p.slice(cut + 1);
      case 'path': return cut > 0 ? p.slice(0, cut) : '';
      case 'fullname': return p;
      case 'isconnected': return true;
      case 'allmodules': {
        const c = new DaoCollection('AllModules', this.app.moduleNames().map(n => new AccessObjectObj(n, 5, () => true)), o => toStr(o.getMember('Name')));
        return args.length ? c.find(args[0]) : c;
      }
      case 'allreports': {
        const vdb = this.app.jet().vdb;
        return (vdb ? vdb.objects('report').then(os => os.map(o => o.name)) : Promise.resolve([] as string[])).then(names => {
          const open = () => (this.app.shell?.openReports?.() ?? []).map(r => lc(r.name));
          const c = new DaoCollection('AllReports', names.map(n => new AccessObjectObj(n, 3, () => open().includes(lc(n)))), o => toStr(o.getMember('Name')));
          return args.length ? c.find(args[0]) : c;
        }) as unknown as VBValue;
      }
      case 'allmacros': {
        const c = new DaoCollection<AccessObjectObj>('AllMacros', [], () => '');
        return args.length ? c.find(args[0]) : c;
      }
    }
    return this.callMethod(name, args) as VBValue;
  }
  setMember(): void { throw new VBRuntimeError(438); }
  callMethod(name: string, args: VBValue[]): VBValue | Promise<VBValue> {
    if (lc(name) === 'allforms') {
      return this.app.formNames().then(names => {
        const c = new DaoCollection('AllForms', names.map(n => new AccessObjectObj(n, 2, () => this.app.openForms.some(f => lc(f.name) === lc(n) && !f.isClosed))), o => toStr(o.getMember('Name')));
        return args.length ? c.find(args[0]) : c;
      });
    }
    if (this.hasMember(name)) return this.getMember(name, args);
    throw new VBRuntimeError(438);
  }
}

/** Application: the other global objects as its members, Echo, Quit, SysCmd. */
export class ApplicationObject implements VBObject {
  readonly vbTypeName = 'Application';
  constructor(private readonly app: AccessApp, private readonly globals: (name: string) => VBObject | undefined) {}
  hasMember(name: string): boolean {
    return ['name', 'version', 'visible', 'forms', 'screen', 'docmd', 'currentproject', 'usercontrol', 'reports', 'run'].includes(lc(name));
  }
  getMember(name: string, args: VBValue[]): VBValue {
    switch (lc(name)) {
      case 'name': return 'VibeDB';
      case 'version': return '9.0';
      case 'visible': case 'usercontrol': return true;
      case 'reports': return new ReportsObject(this.app);
    }
    const g = this.globals(name);
    if (!g) return this.callMethod(name, args) as VBValue;
    return args.length && g.defaultMember ? g.getMember(g.defaultMember, args) : g;
  }
  setMember(name: string): void { if (lc(name) !== 'visible') throw new VBRuntimeError(438); }
  callMethod(name: string, args: VBValue[]): VBValue | Promise<VBValue> {
    switch (lc(name)) {
      case 'currentdb': return this.app.currentDbObject();
      case 'echo': case 'setoption': case 'refreshdatabasewindow': return Empty;
      case 'getoption': return Empty;
      case 'quit': return (this.globals('DoCmd') as VBObject).callMethod('Quit', []);
      case 'run': {
        if (!args.length) throw new VBRuntimeError(450);
        return wrap(this.app.runProcedureByName(str(args[0]), args.slice(1).map(plain)));
      }
      case 'syscmd': return sysCmd(this.app, args);
      case 'dlookup': case 'dcount': case 'dsum': case 'davg': case 'dmin': case 'dmax': case 'dfirst': case 'dlast':
        return domainAggregate(this.app.jet(), name, str(args[0]), str(args[1]), str(args[2]));
      case 'nz': {
        const v = plain(args[0] ?? Null);
        return v instanceof NullT || v instanceof EmptyT ? (given(args[1]) ? plain(args[1]) : '') : v;
      }
    }
    if (this.hasMember(name)) return this.getMember(name, args);
    throw new VBRuntimeError(438);
  }
}

function sysCmd(app: AccessApp, a: VBValue[]): VBValue {
  switch (num(a[0], 0)) {
    case 10: {   // acSysCmdGetObjectState
      if (num(a[1], 2) !== 2) return 0;
      const f = app.openForms.find(x => lc(x.name) === lc(str(a[2])) && !x.isClosed);
      return f ? 1 | (f.dirty ? 2 : 0) | (f.isNewRecord ? 4 : 0) : 0;
    }
    case 7: return '9.0';     // acSysCmdAccessVer
    case 6: return false;     // acSysCmdRuntime
    default: return Null;     // status bar text and meters
  }
}

/** The object behind the VBA wrappers of builtins.ts. */
export class HostObject implements VBObject {
  readonly vbTypeName = 'VibeDBHost';
  constructor(private readonly app: AccessApp) {}
  hasMember(): boolean { return false; }
  getMember(name: string, args: VBValue[]): VBValue { return this.callMethod(name, args) as VBValue; }
  setMember(): void { throw new VBRuntimeError(438); }
  callMethod(name: string, a: VBValue[]): VBValue | Promise<VBValue> {
    switch (lc(name)) {
      case 'domain': return domainAggregate(this.app.jet(), str(a[0]), str(a[1]), str(a[2]), str(a[3]));
      case 'syscmd': return sysCmd(this.app, a);
    }
    throw new VBRuntimeError(438);
  }
}
