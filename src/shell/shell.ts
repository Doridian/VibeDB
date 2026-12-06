// The main window: menu bar, toolbar, the MDI area with the Database Window, the Immediate window and the status bar.
// The layout is VibeBasic's IDE layout with its Toolbox, Project Explorer and Properties panes hidden (the form and report
// designers bring them back later).

import type { Backend } from '@vb/backend/backend';
import { buildLayout, type IdeLayout } from '@vb/ide/layout';
import { createImmediateWindow } from '@vb/ide/immediate';
import { bindShortcuts, createMenubar, type MenuDef, type MenuItem } from '@vb/ui98/menubar';
import { createToolbar } from '@vb/ui98/toolbar';
import { cascadeRects, tileRects } from '@vb/model/mdi';
import { inputBox98, messageBox98, showDialog98 } from '@vb/ui98/dialogs';
import { h } from '@vb/ui98/dom';
import { parseDbError, type VdbApi } from '../backend/vdbApi';
import { VdbFile } from '../db/vdbFile';
import { SchemaStore } from '../schema/schemaStore';
import { RelationshipStore } from '../schema/relationships';
import { openRelationshipsWindow, type RelationshipsWindow } from '../relationships/relationshipsWindow';
import { REL_ICONS } from '../relationships/relationshipIcons';
import { VbaWorkspace, type Immediate } from '../vba/vbaWorkspace';
import { DatabaseWindow, type Category, type CreateHow } from './databaseWindow';
import { ICONS } from './icons';
import { openDatasheet, type Datasheet } from '../datasheet/datasheet';
import { openTableDesign, type TableDesign } from '../tableDesign/tableDesign';
import { openDataEntry } from '../tableDesign/dataEntry';
import { openTableWizard } from '../tableDesign/tableWizard';
import { RecentFiles } from './recentFiles';
import { QueryStore } from '../query/queryStore';
import { runQuery, type RunUi } from '../query/queryRunner';
import { createVibeTraders } from '../demo/vibeTraders';
import { askParameter, shellRunUi } from './queryUi';
import type { RunSession } from '@vb/run/session';
import { openQueryDesign, type QueryDesign } from '../query/design/queryDesign';
import { FormDesigns } from '../forms/design/formShell';
import { FD_ICONS } from '../forms/design/formIcons';
import { ReportShell, type ReportView } from '../reports/reportShell';
import { exportSelected, importExternalData, type Changed, type ImportExportContext } from '../importExport';
import { askStartup } from '../startup/startupDialog';
import { DEFAULT_STARTUP, loadStartup, saveStartup, type StartupOptions } from '../startup/startupOptions';
import { switchboardManager } from '../startup/switchboardManager';
import { AiFeatures } from '../ai/aiFeatures';
import { renameFieldInObjects, renameTableInObjects } from '../schema/nameAutoCorrect';
import type { MdiWindow } from '@vb/ui98/mdiWindow';
import './shell.css';

/** Where an MDI window is (CSS pixels in its host), so the view that replaces it can take the same place. */
interface Bounds { left: string; top: string; width: string; height: string }
const boundsOf = (el: HTMLElement): Bounds => ({ left: el.style.left, top: el.style.top, width: el.style.width, height: el.style.height });
const applyBounds = (el: HTMLElement, b: Bounds): void => { el.style.left = b.left; el.style.top = b.top; el.style.width = b.width; el.style.height = b.height; };

const VDB_FILTER = [{ name: 'VibeDB Database', extensions: ['vdb'] }];
const APP = 'VibeDB';

/** The phase each object designer arrives in (docs/PLAN.md), for the "not yet" message. */
const COMING: Record<Exclude<Category, 'module'>, string> = {
  table: 'Table Design view (phase 2)',
  query: 'Query Design view (phase 4)',
  form: 'Form view (phase 6)',
  report: 'Report Design view (phase 8)',
};

export class Shell {
  readonly layout: IdeLayout;
  readonly workspace: VbaWorkspace;
  private vdb: VdbFile | null = null;
  private schema: SchemaStore | null = null;
  private queries: QueryStore | null = null;
  /** Datasheets of query results. */
  private queryResults = new Set<Datasheet>();
  /** Open Query Design windows by query name ('' for a new, unsaved query). */
  private queryDesigns = new Set<{ name: string; design: QueryDesign }>();
  private relationships: RelationshipsWindow | null = null;
  /** Form Design windows, the Form Wizard and AutoForm. */
  readonly forms: FormDesigns;
  /** Print Preview windows, the Report Wizard and AutoReport. */
  readonly reports: ReportShell;
  private dbWindow: DatabaseWindow | null = null;
  private tableWindows = new Map<string, Datasheet>();
  /** Open Table Design windows by lower-case table name ('' keys are new, unsaved tables). */
  private designWindows = new Set<{ name: string; design: TableDesign }>();
  private immediate: Immediate;
  private menus: MenuDef[];
  private menubar: { refresh(): void };
  private toolbar: { refresh(): void };
  private runPoll: ReturnType<typeof setInterval> | undefined;
  private status: HTMLElement;
  private recent = new RecentFiles();
  private wasRunning = false;
  private readonly doc: Document;
  /** The startup options in force for the open database (null: none open). Defaults when Shift bypassed them. */
  private startup: StartupOptions | null = null;
  /** Shift is held (seen on the last key or mouse event): opening a database then skips its startup options. */
  private shiftDown = false;
  private aiFeatures: AiFeatures | null = null;

  constructor(root: HTMLElement, private readonly backend: Backend, private readonly vdbApi: VdbApi) {
    this.doc = root.ownerDocument;
    this.layout = buildLayout(root);
    root.classList.add('vdb-shell');
    for (const p of ['toolbox', 'project', 'properties'] as const) this.layout.setPaneVisible(p, false);

    this.workspace = new VbaWorkspace({
      mdiHost: this.layout.mdiHost, backend,
      immediate: () => this.immediate,
      onChange: () => this.refreshUi(),
      onError: e => void this.showError(e),
      debug: { localsHost: this.layout.localsHost, watchHost: this.layout.watchHost, showPane: n => this.layout.setPaneVisible(n, true) },
      onFormCode: (form, code) => this.forms.codeChanged(form, code),
      onReportCode: (report, code) => this.reports.codeChanged(report, code),
      shell: {
        openTable: name => this.open('table', name),
        showResults: (title, sql, params, columns) => this.queryUi().showResults(title, sql, params, columns),
        askParameter: name => askParameter(this.doc, name),
        dataChanged: () => { for (const d of this.tableWindows.values()) void d.refresh().catch(e => this.showError(e)); },
        quit: () => void this.exit(),
        showDatabaseWindow: () => this.showDatabaseWindow(),
        openReport: (name, view, o) => this.reports.openReport(name, view, o.where, o),
        closeReport: async name => this.reports.closeReport(name),
        openReports: () => this.reports.openReports(),
        outputReport: (name, path) => this.reports.outputPdf(name, path),
      },
    });
    this.forms = new FormDesigns({
      mdiHost: this.layout.mdiHost, workspace: this.workspace,
      vdb: () => this.vdb, schema: () => this.schema, queries: () => this.queries,
      offset: () => this.tableWindows.size + this.designWindows.size + this.queryDesigns.size + this.forms.windows.length,
      formView: () => this.formViewHook(),
      formsChanged: () => this.showDatabaseWindowCategory('form'),
      queryBuilder: sql => this.queryBuilder(sql),
      openQuery: name => void this.openQueryDesign(name),
      showError: e => void this.showError(e),
    });
    this.reports = new ReportShell({
      mdiHost: this.layout.mdiHost, backend,
      vdb: () => this.vdb, schema: () => this.schema, queries: () => this.queries,
      offset: () => this.tableWindows.size + this.designWindows.size + this.queryDesigns.size + this.forms.windows.length + this.reports.windows,
      reportsChanged: () => this.showDatabaseWindowCategory('report'),
      showError: e => void this.showError(e),
      code: {
        open: (report, code, proc) => { void this.workspace.openFormModule(report, code, proc, 'report').catch(e => this.showError(e)); },
        live: report => this.workspace.formModuleCode(report, 'report'),
        saved: (report, code) => this.workspace.formModuleSaved(report, code, 'report'),
      },
      queryBuilder: sql => this.queryBuilder(sql),
      openQuery: name => void this.openQueryDesign(name),
      // a report with event procedures runs them in the program (started for it when none runs)
      withCode: (rep, body) => this.workspace.withReport(rep, body),
    });
    // with no program running, a line starts one (CurrentDb, DoCmd, DLookup and the modules' functions work)
    this.immediate = createImmediateWindow(this.layout.immediateHost, () => this.workspace.immediateTarget() as RunSession | null, () => this.workspace.ide.project,
      { beforeCommand: () => this.workspace.run.applyEdits() });   // Edit and Continue: edits apply before a command
    const showImmediate = this.immediate.show.bind(this.immediate);
    this.immediate.show = () => { this.layout.setPaneVisible('immediate', true); showImmediate(); };

    this.menus = this.buildMenus();
    this.menubar = createMenubar(this.layout.menubarHost, this.menus);
    const win = this.doc.defaultView ?? window;
    bindShortcuts(this.menus, win);
    for (const t of ['keydown', 'keyup', 'mousedown', 'click'] as const) {
      win.addEventListener(t, e => { this.shiftDown = (e as KeyboardEvent | MouseEvent).shiftKey; }, true);
    }
    // Startup: "Allow Default Shortcut Menus" off stops the right-click menus of datasheets and forms
    this.layout.mdiHost.addEventListener('contextmenu', e => {
      if (this.startup && !this.startup.allowShortcutMenus) { e.preventDefault(); e.stopPropagation(); }
    }, true);
    this.toolbar = createToolbar(this.layout.toolbarHost, [
      { icon: ICONS.newItem, title: 'New Database (Ctrl+N)', action: () => void this.newDatabase() },
      { icon: ICONS.open, title: 'Open Database (Ctrl+O)', action: () => void this.openDatabase() },
      { separator: true },
      { icon: ICONS.database, title: 'Database Window (F11)', action: () => this.showDatabaseWindow(), enabled: () => !!this.vdb && this.specialKeys() },
      { icon: ICONS.module, title: 'New Module', action: () => void this.create('module', 'design'), enabled: () => !!this.vdb },
      { icon: REL_ICONS.window, title: 'Relationships', action: () => void this.showRelationships(), enabled: () => !!this.vdb },
      { icon: FD_ICONS.autoForm, title: 'AutoForm', action: () => void this.autoForm(), enabled: () => !!this.vdb },
      { separator: true },
      { icon: ICONS.run, title: 'Run Sub (F5)', action: () => void this.workspace.runSub(), enabled: () => !!this.vdb && !this.workspace.executing },
      { icon: ICONS.stop, title: 'Reset', action: () => this.workspace.stop(), enabled: () => this.workspace.running },
      { icon: ICONS.immediate, title: 'Immediate Window (Ctrl+G)', action: () => { this.immediate.show(); this.immediate.focus(); } },
    ]);
    this.status = h('span', {}, 'Ready');
    this.layout.statusHost.append(this.status);
    this.refreshUi();
  }

  /** The AI features (src/ai), made on first use. */
  private get ai(): AiFeatures {
    return this.aiFeatures ??= new AiFeatures({
      doc: this.doc, backend: this.backend, vdbApi: this.vdbApi, ide: this.workspace.ide,
      stores: () => (this.vdb && this.schema && this.queries ? { vdb: this.vdb, schema: this.schema, queries: this.queries } : null),
      pickNewPath: () => this.backend.showSaveDialog(VDB_FILTER, 'File New Database', '', 'db1.vdb'),
      closeDatabase: () => this.closeDatabase(), openPath: p => this.openPath(p), showError: e => this.showError(e),
    });
  }

  private buildMenus(): MenuDef[] {
    const hasDb = () => !!this.vdb;
    const recentItems = (): MenuItem[] => this.recent.list().map((p, i) => ({
      label: `&${i + 1} ${p.split(/[\\/]/).pop()}`, action: () => void this.openPath(p),
    }));
    const windowMenu: MenuDef = {
      label: '&Window',
      items: [],
    };
    // the list of open windows is read each time the menu opens
    Object.defineProperty(windowMenu, 'items', { get: (): MenuItem[] => this.windowItems(hasDb) });
    const file: MenuDef = {
      label: '&File',
      items: [
        { label: '&New Database...', shortcut: 'Ctrl+N', action: () => void this.newDatabase() },
        { label: 'New Database from &Description...', action: () => void this.ai.describeDatabase().catch(e => this.showError(e)) },
        { label: '&Open Database...', shortcut: 'Ctrl+O', action: () => void this.openDatabase() },
        { label: '&Close', action: () => void this.closeDatabase(), enabled: hasDb },
        { separator: true, label: '' },
        { label: '&Save', shortcut: 'Ctrl+S', action: () => void this.workspace.flush().catch(e => this.showError(e)), enabled: hasDb },
        { separator: true, label: '' },
        { label: 'Get &External Data', submenu: [{ label: '&Import...', action: () => void this.importExport(importExternalData), enabled: hasDb }], enabled: hasDb },
        { label: '&Export...', action: () => void this.importExport(exportSelected), enabled: hasDb },
        { separator: true, label: '' },
        { label: 'Recent &Files', submenu: [], enabled: () => this.recent.list().length > 0 },
        { separator: true, label: '' },
        { label: 'E&xit', action: () => void this.exit() },
      ],
    };
    // the submenu is rebuilt from the list each time the menu opens
    Object.defineProperty(file.items.find(i => i.label === 'Recent &Files')!, 'submenu', { get: recentItems });
    return [
      file,
      {
        label: '&View',
        items: [
          { label: '&Database Objects', submenu: (['table', 'query', 'form', 'report', 'module'] as Category[]).map(c => ({
            label: `&${c === 'query' ? 'Queries' : `${c[0].toUpperCase()}${c.slice(1)}s`}`,
            action: () => { this.showDatabaseWindow(); void this.dbWindow?.show(c); }, enabled: () => hasDb() && this.specialKeys(),
          })) },
          { label: '&Immediate Window', shortcut: 'Ctrl+G', action: () => { this.immediate.show(); this.immediate.focus(); } },
          ...this.workspace.debugViewItems(),
        ],
      },
      {
        label: '&Insert',
        items: [
          { label: '&Table', action: () => void this.create('table', 'design'), enabled: hasDb },
          { label: '&Query', action: () => void this.create('query', 'design'), enabled: hasDb },
          { label: '&Form', action: () => void this.create('form', 'design'), enabled: hasDb },
          { label: '&AutoForm', action: () => void this.autoForm(), enabled: hasDb },
          { label: '&Report', action: () => void this.create('report', 'design'), enabled: hasDb },
          { label: 'AutoRe&port', submenu: [
            { label: 'AutoReport: &Columnar', action: () => void this.autoReport('columnar'), enabled: hasDb },
            { label: 'AutoReport: &Tabular', action: () => void this.autoReport('tabular'), enabled: hasDb },
          ], enabled: hasDb },
          { label: '&Module', action: () => void this.create('module', 'design'), enabled: hasDb },
        ],
      },
      {
        label: '&Tools',
        items: [
          { label: '&Relationships...', action: () => void this.showRelationships(), enabled: hasDb },
          { label: 'Data&base Utilities', enabled: hasDb, submenu: [
            { label: '&Switchboard Manager...', action: () => void this.switchboardManager(), enabled: hasDb },
          ] },
          { separator: true, label: '' },
          { label: 'Start&up...', action: () => void this.startupDialog(), enabled: hasDb },
          { separator: true, label: '' },
          { label: 'Ask AI About &Code...', action: () => void this.ai.askAboutCode().catch(e => this.showError(e)), enabled: hasDb },
          { label: 'A&I Settings...', action: () => void this.ai.openSettings().catch(e => this.showError(e)) },
        ],
      },
      ...this.workspace.debugMenus(),
      windowMenu,
      {
        label: '&Help',
        items: [
          { label: '&Sample Database...', action: () => void this.sampleDatabase() },
          { separator: true, label: '' },
          { label: '&About VibeDB...', action: () => void this.about() },
        ],
      },
    ];
  }

  /** Open child windows of the MDI area, back to front, that are showing. */
  private mdiWindows(): HTMLElement[] {
    return [...this.layout.mdiHost.children].filter((c): c is HTMLElement => c.classList.contains('mdi98') && (c as HTMLElement).style.display !== 'none')
      .sort((a, b) => Number(a.style.zIndex || 0) - Number(b.style.zIndex || 0));
  }

  private arrangeWindows(how: 'cascade' | 'horizontal' | 'vertical'): void {
    const wins = this.mdiWindows().filter(w => !w.classList.contains('vfr-popup'));
    if (!wins.length) return;
    const ws = { width: this.layout.mdiHost.clientWidth, height: this.layout.mdiHost.clientHeight };
    const rects = how === 'cascade'
      ? cascadeRects(wins.map(w => ({ width: w.offsetWidth, height: w.offsetHeight })), ws)
      : tileRects(wins.length, ws, how === 'vertical');
    wins.forEach((w, i) => {
      const r = rects[i];
      Object.assign(w.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
      w.dispatchEvent(new CustomEvent('mdiresize'));
    });
  }

  private windowItems(hasDb: () => boolean): MenuItem[] {
    const wins = this.mdiWindows().reverse();   // front first
    const list: MenuItem[] = wins.slice(0, 9).map((w, i) => ({
      label: `&${i + 1} ${(w.querySelector('.title-bar-text')?.textContent ?? '').replace(/&/g, '&&')}`,
      checked: () => w.classList.contains('active'),
      action: () => w.dispatchEvent(new MouseEvent('mousedown', { bubbles: false })),
    }));
    return [
      { label: '&Database Window', shortcut: 'F11', action: () => this.showDatabaseWindow(), enabled: () => hasDb() && this.specialKeys() },
      { separator: true, label: '' },
      { label: '&Cascade', action: () => this.arrangeWindows('cascade'), enabled: () => wins.length > 0 },
      { label: 'Tile &Horizontally', action: () => this.arrangeWindows('horizontal'), enabled: () => wins.length > 0 },
      { label: 'Tile &Vertically', action: () => this.arrangeWindows('vertical'), enabled: () => wins.length > 0 },
      ...(list.length ? [{ separator: true, label: '' }, ...list] : []),
    ];
  }

  private refreshUi(): void {
    // a program may have changed tables: open datasheets re-read when it ends
    if (this.wasRunning && !this.workspace.running) for (const d of this.tableWindows.values()) void d.refresh().catch(e => this.showError(e));
    this.wasRunning = this.workspace?.running ?? false;
    this.menubar?.refresh();
    this.toolbar?.refresh();
    const title = this.startup?.appTitle || (this.vdb ? `${APP} - ${this.vdb.name}` : APP);
    if (this.doc.title !== title) this.setWindowTitle(title);
    const mode = this.workspace.mode;
    if (this.status) this.status.textContent = mode === 'break' ? 'Break' : mode === 'run' && this.workspace.executing ? 'Running...' : 'Ready';
    // forms keep the program alive while idle: poll until it ends to follow it in and out of event code
    if (mode === 'run' && !this.runPoll) this.runPoll = setInterval(() => this.refreshUi(), 150);
    else if (mode !== 'run' && this.runPoll) { clearInterval(this.runPoll); this.runPoll = undefined; }
  }

  async showError(e: unknown): Promise<void> {
    const { number, message } = parseDbError(e);
    await messageBox98(this.doc, { prompt: number ? `${message}\n\n(Error ${number})` : message, title: APP, buttons: 16 });
  }

  // -- databases --------------------------------------------------------------------------------------------------

  async newDatabase(): Promise<void> {
    const path = await this.backend.showSaveDialog(VDB_FILTER, 'File New Database', '', 'db1.vdb');
    if (!path) return;
    await this.openPath(/\.vdb$/i.test(path) ? path : `${path}.vdb`);
  }

  /** Help > Sample Database: builds Vibe Traders in a file of the user's choice and opens it. */
  async sampleDatabase(): Promise<void> {
    const picked = await this.backend.showSaveDialog(VDB_FILTER, 'Save Sample Database', '', 'Vibe Traders.vdb');
    if (!picked) return;
    const path = /\.vdb$/i.test(picked) ? picked : `${picked}.vdb`;
    if (!(await this.closeDatabase())) return;
    const prevStatus = this.status?.textContent ?? 'Ready';
    if (this.status) this.status.textContent = 'Building the Vibe Traders sample database...';
    this.doc.body.style.cursor = 'wait';
    try {
      const vdb = await VdbFile.open(this.vdbApi, path);
      try {
        if ((await vdb.tables()).length) throw new Error('That file already contains a database. Choose a new file name for the sample database.');
        await createVibeTraders(vdb);
      } finally {
        await vdb.close();
      }
    } catch (e) {
      await this.showError(e);
      return;
    } finally {
      this.doc.body.style.cursor = '';
      if (this.status) this.status.textContent = prevStatus;
    }
    await this.openPath(path);
  }

  async openDatabase(): Promise<void> {
    const path = await this.backend.showOpenDialog(VDB_FILTER, 'Open', '');
    if (path) await this.openPath(path);
  }

  /** The page's title, and the desktop window's. */
  private setWindowTitle(title: string): void {
    this.doc.title = title;
    if (this.backend.kind !== 'tauri') return;
    void import('@tauri-apps/api/window').then(m => m.getCurrentWindow().setTitle(title)).catch(() => {});
  }

  /**
   * Opens a database and applies its startup options (title, Display Form, AutoExec, menus ...) unless Shift is held or
   * `bypassStartup` is set: then it opens the plain way.
   */
  async openPath(path: string, opts: { bypassStartup?: boolean } = {}): Promise<void> {
    const bypass = !!opts.bypassStartup || this.shiftDown;
    if (!(await this.closeDatabase())) return;
    let vdb: VdbFile;
    try {
      vdb = await VdbFile.open(this.vdbApi, path);
    } catch (e) {
      this.recent.remove(path);
      await this.showError(e);
      return;
    }
    this.vdb = vdb;
    this.schema = new SchemaStore(vdb);
    await this.schema.cleanup().catch(() => {});
    this.queries = new QueryStore(vdb, this.schema);
    await this.queries.refreshViews().catch(() => {});
    this.recent.add(path);
    await this.workspace.load(vdb);
    this.dbWindow = new DatabaseWindow(this.layout.mdiHost, vdb.name, {
      list: cat => this.list(cat),
      open: (cat, name) => void this.open(cat, name),
      design: (cat, name) => void this.design(cat, name),
      create: (cat, how) => void this.create(cat, how),
      remove: (cat, name) => this.remove(cat, name),
      rename: (cat, from, to) => this.rename(cat, from, to),
      close: () => void this.closeDatabase(),
      error: e => void this.showError(e),
    });
    this.refreshUi();
    await this.applyStartup(bypass);
  }

  // -- startup options --------------------------------------------------------------------------------------------

  private specialKeys(): boolean { return !this.startup || this.startup.allowSpecialKeys; }

  /** Applies the database's startup options (not when bypassed), then opens the Display Form and runs AutoExec. */
  private async applyStartup(bypass: boolean): Promise<void> {
    const vdb = this.vdb;
    if (!vdb) return;
    const o = bypass ? { ...DEFAULT_STARTUP } : await loadStartup(vdb);
    if (this.vdb !== vdb) return;
    this.startup = o;
    this.applyChrome();
    if (bypass) return;
    try {
      await this.workspace.runStartup(o.displayForm || null);
    } catch (e) {
      await this.showError(e);
    }
  }

  /** The parts of the main window the startup options switch on and off. */
  private applyChrome(): void {
    const o = this.startup ?? DEFAULT_STARTUP;
    this.layout.statusHost.style.display = o.showStatusBar ? '' : 'none';
    this.layout.toolbarHost.style.display = o.allowBuiltInToolbars ? '' : 'none';
    const design = new Set(['Insert', 'Tools', 'Run', 'Debug']);
    this.layout.menubarHost.querySelectorAll<HTMLElement>('.mb98-top').forEach((el, i) => {
      el.style.display = !o.allowFullMenus && design.has(this.menus[i]?.label.replace('&', '') ?? '') ? 'none' : '';
    });
    if (this.dbWindow) this.dbWindow.win.el.style.display = o.showDatabaseWindow ? '' : 'none';
    this.menubar.refresh();
    this.toolbar.refresh();
    this.refreshUi();
  }

  /** Tools > Startup...: the options are kept in the file and apply the next time the database opens. */
  private async startupDialog(): Promise<void> {
    const vdb = this.vdb;
    if (!vdb) return;
    try {
      const cur = await loadStartup(vdb);
      const forms = (await vdb.objects('form')).map(f => f.name);
      const next = await askStartup(this.doc, cur, forms);
      if (next) await saveStartup(vdb, next);
    } catch (e) {
      await this.showError(e);
    }
  }

  /** The Open Report command needs `openReport` on the shell (reports arrive with phase 8). */
  private hasReports(): boolean {
    return typeof (this as unknown as { openReport?: unknown }).openReport === 'function';
  }

  /** Tools > Database Utilities > Switchboard Manager. */
  private async switchboardManager(): Promise<void> {
    const vdb = this.vdb;
    if (!vdb) return;
    try {
      const wrote = await switchboardManager(this.doc, {
        vdb, reports: this.hasReports(),
        forms: async () => (await vdb.objects('form')).map(f => f.name).filter(n => n.toLowerCase() !== 'switchboard'),
        reportNames: async () => (await vdb.objects('report')).map(r => r.name),
        startupForm: async () => (await loadStartup(vdb)).displayForm,
        setStartupForm: async name => { await saveStartup(vdb, { ...(await loadStartup(vdb)), displayForm: name }); },
      });
      if (wrote) {
        this.showDatabaseWindowCategory('table');
        this.showDatabaseWindowCategory('form');
        // forms run in the program that was compiled when it started: the new Switchboard needs a fresh one
        if (this.workspace.mode === 'run' && this.workspace.openForms.length) {
          await messageBox98(this.doc, { prompt: 'The open forms are closed so that the new Switchboard form can run.', title: APP, buttons: 64 });
          await this.workspace.currentSession?.closeForms();
        }
      }
    } catch (e) {
      await this.showError(e);
    }
  }

  /** Closes the database and its windows; false when the user cancelled (a form design with unsaved changes asked). */
  async closeDatabase(): Promise<boolean> {
    if (!this.vdb) return true;
    if (!(await this.forms.confirmClose())) return false;
    if (!(await this.reports.confirmClose())) return false;
    const vdb = this.vdb;
    await this.workspace.unload();
    for (const d of this.tableWindows.values()) d.win.close();
    for (const d of [...this.queryDesigns]) d.design.win.close();
    this.queryDesigns.clear();
    for (const d of [...this.queryResults]) d.win.close();
    this.queryResults.clear();
    this.tableWindows.clear();
    this.relationships?.win.close();
    this.forms.closeAll();
    this.reports.closeAll();
    for (const d of this.designWindows) d.design.win.close();
    this.designWindows.clear();
    this.dbWindow?.dispose();
    this.dbWindow = null;
    this.startup = null;
    this.applyChrome();
    this.vdb = null;
    this.schema = null;
    this.queries = null;
    await vdb.close().catch(() => {});
    this.refreshUi();
    return true;
  }

  /** F11, Window > Database Window and DoCmd.SelectObject ..., True: also when the startup options hid it. */
  private showDatabaseWindow(): void {
    const w = this.dbWindow;
    if (!w) return;
    w.win.el.style.display = '';
    w.win.activate();
  }

  private async exit(): Promise<void> {
    if (!(await this.closeDatabase())) return;
    await this.backend.quitApp();
  }

  // -- Database Window actions ------------------------------------------------------------------------------------

  private async list(cat: Category): Promise<string[]> {
    if (!this.vdb) return [];
    if (cat === 'table') return this.vdb.tables();
    if (cat === 'module') return this.workspace.modules.filter(m => m.kind !== 'class').map(m => m.name);
    return (await this.vdb.objects(cat)).map(o => o.name);
  }

  private async open(cat: Category, name: string, bounds?: Bounds): Promise<void> {
    if (!this.vdb) return;
    if (cat === 'module') { this.workspace.openModule(name); return; }
    if (cat === 'table') {
      const key = name.toLowerCase();
      const existing = this.tableWindows.get(key);
      if (existing) { existing.win.activate(); return; }
      try {
        const ds = await openDatasheet({
          mdiHost: this.layout.mdiHost, vdb: this.vdb, schema: this.schema!, table: name,
          offset: this.tableWindows.size + this.designWindows.size, onError: e => void this.showError(e),
          openDesign: () => this.switchView(ds.win, b => this.openDesign(name, b)),
        });
        if (bounds) applyBounds(ds.win.el, bounds);
        this.tableWindows.set(key, ds);
        const prev = ds.win.onClose;
        // the datasheet may refuse (it saves a dirty record first and closes itself afterwards)
        ds.win.onClose = () => {
          const ok = prev ? prev() : true;
          if (ok !== false) this.tableWindows.delete(key);
          return ok;
        };
      } catch (e) {
        await this.showError(e);
      }
      return;
    }
    if (cat === 'query') { await this.runSavedQuery(name); return; }
    if (cat === 'form') { await this.openForm(name); return; }
    if (cat === 'report') { await this.openReport(name); return; }
    await this.notYet(COMING[cat]);
  }

  /**
   * Opens form `name` in Form view (its Default View unless `opts.view` says otherwise). Used by the Database Window and
   * Form Design's Form View button; later by DoCmd.OpenForm.
   */
  async openForm(name: string, opts?: import('../forms/run/formRuntime').OpenFormOptions): Promise<void> {
    if (!this.vdb) return;
    try {
      await this.workspace.openForm(name, opts);
    } catch (e) {
      await this.showError(e);
    }
  }

  /** Opens report `name`: Print Preview (default), printed at once ('normal') or Design. Used by the Database Window and
   *  DoCmd.OpenReport (`where`: a Jet WHERE condition without the keyword). */
  async openReport(name: string, view: ReportView = 'preview', where?: string): Promise<void> {
    if (!this.vdb) return;
    try {
      await this.reports.openReport(name, view, where);
    } catch (e) {
      await this.showError(e);
    }
  }

  /** Insert > AutoReport: over the table or query selected in the Database Window, or one the user picks. */
  private async autoReport(kind: 'columnar' | 'tabular'): Promise<void> {
    const w = this.dbWindow;
    const src = w && (w.currentCategory === 'table' || w.currentCategory === 'query') ? w.selectedName : null;
    try {
      await this.reports.autoReport(kind, src);
    } catch (e) {
      await this.showError(e);
    }
  }

  /** Form Design's Form View button. */
  private formViewHook(): (name: string) => unknown {
    return (n: string) => this.openForm(n);
  }

  /** Insert > AutoForm: over the table or query selected in the Database Window, or one the user picks. */
  private async autoForm(): Promise<void> {
    const w = this.dbWindow;
    const src = w && (w.currentCategory === 'table' || w.currentCategory === 'query') ? w.selectedName : null;
    try {
      await this.forms.autoForm(src);
    } catch (e) {
      await this.showError(e);
    }
  }

  /** Query Design for `name` (null: a new query); an open one comes to the front. */
  private async openQueryDesign(name: string | null): Promise<void> {
    if (!this.vdb || !this.schema || !this.queries) return;
    const existing = name && [...this.queryDesigns].find(d => d.name.toLowerCase() === name.toLowerCase());
    if (existing) { existing.design.win.activate(); return; }
    const rels = new RelationshipStore(this.vdb, this.schema);
    try {
      const entry = { name: name ?? '', design: null as unknown as QueryDesign };
      entry.design = await openQueryDesign({
        mdiHost: this.layout.mdiHost, api: this.queries, relationships: () => rels.list(), name,
        ask: () => this.ai.askForSql(),
        offset: this.tableWindows.size + this.designWindows.size + this.queryDesigns.size,
        run: (sql, n) => this.runSql(sql, n ?? 'Query1'),
        onSaved: saved => { entry.name = saved; this.showDatabaseWindowCategory('query'); },
        onError: e => void this.showError(e),
      });
      this.queryDesigns.add(entry);
      const prev = entry.design.win.onClose;
      entry.design.win.onClose = () => {
        const ok = prev ? prev() : true;
        if (ok !== false) this.queryDesigns.delete(entry);
        return ok;
      };
    } catch (e) {
      await this.showError(e);
    }
  }

  /** The Query Builder behind a RecordSource / RowSource property: Query Design on `sql`; resolves with the SQL the user
   *  applied when the window closes, or null. */
  private queryBuilder(sql: string): Promise<string | null> {
    if (!this.vdb || !this.schema || !this.queries) return Promise.resolve(null);
    const rels = new RelationshipStore(this.vdb, this.schema);
    return new Promise<string | null>(resolve => {
      let applied: string | null = null;
      const entry = { name: '', design: null as unknown as QueryDesign };
      openQueryDesign({
        mdiHost: this.layout.mdiHost, api: this.queries!, relationships: () => rels.list(), name: null,
        ask: () => this.ai.askForSql(),
        offset: this.tableWindows.size + this.designWindows.size + this.queryDesigns.size,
        run: (q, n) => this.runSql(q, n ?? 'Query1'),
        onSaved: () => {},
        onError: e => void this.showError(e),
        builder: { sql, apply: q => { applied = q; } },
      }).then(design => {
        entry.design = design;
        this.queryDesigns.add(entry);
        const prev = design.win.onClose;
        design.win.onClose = () => {
          const ok = prev ? prev() : true;
          if (ok !== false) { this.queryDesigns.delete(entry); resolve(applied); }
          return ok;
        };
      }, e => { void this.showError(e); resolve(null); });
    });
  }

  /** Opens a saved query: its datasheet, or for an action query its confirmations. */
  private async runSavedQuery(name: string): Promise<void> {
    const q = await this.queries?.get(name);
    if (!q) return;
    await this.runSql(q.sql, q.name);
  }

  private queryUi(): RunUi {
    if (!this.vdb || !this.schema) throw new Error('No database is open.');
    return shellRunUi({
      doc: this.doc, mdiHost: this.layout.mdiHost, vdb: this.vdb, schema: this.schema, windows: this.queryResults,
      offset: () => this.tableWindows.size + this.designWindows.size + this.queryResults.size, onError: e => void this.showError(e),
    });
  }

  /** Runs Jet SQL (a saved query's, or the Query Design view's) with the main window's dialogs. */
  async runSql(sql: string, title: string): Promise<void> {
    if (!this.vdb || !this.schema || !this.queries) return;
    const ui = this.queryUi();
    try {
      const outcome = await runQuery({ vdb: this.vdb, schema: this.schema, queries: this.queries }, sql, title, ui);
      if (outcome === 'done') {
        // an action query changed data or made a table
        for (const d of this.tableWindows.values()) void d.refresh().catch(e => this.showError(e));
        this.showDatabaseWindowCategory('table');
      }
    } catch (e) {
      await this.showError(e);
    }
  }

  private async design(cat: Category, name: string): Promise<void> {
    if (cat === 'module') { this.workspace.openModule(name); return; }
    if (cat === 'table') { await this.openDesign(name); return; }
    if (cat === 'query') { await this.openQueryDesign(name); return; }
    if (cat === 'form') { await this.forms.design(name); return; }
    if (cat === 'report') { await this.reports.design(name).catch(e => this.showError(e)); return; }
    await this.notYet(COMING[cat]);
  }

  private async create(cat: Category, how: CreateHow): Promise<void> {
    if (!this.vdb) return;
    if (cat === 'module') {
      try {
        await this.workspace.newModule();
      } catch (e) {
        await this.showError(e);
      }
      this.showDatabaseWindowCategory('module');
      return;
    }
    if (cat === 'table' && how === 'design') { await this.openDesign(null); return; }
    if (cat === 'query' && how === 'design') { await this.openQueryDesign(null); return; }
    if (cat === 'table' && how === 'data') { await this.openDataEntry(); return; }
    if (cat === 'table' && how === 'wizard') { await this.openTableWizard(); return; }
    if (cat === 'form' && how === 'design') { await this.forms.design(null); return; }
    if (cat === 'form' && how === 'wizard') { await this.forms.wizard().catch(e => this.showError(e)); return; }
    if (cat === 'report' && how === 'wizard') { await this.reports.wizard().catch(e => this.showError(e)); return; }
    if (cat === 'report' && how === 'design') { await this.reports.design(null).catch(e => this.showError(e)); return; }
    await this.notYet(how === 'wizard' ? `The ${cat} wizard` : COMING[cat]);
  }

  /** "Create table by entering data": a blank datasheet that becomes a table when saved. */
  private async openDataEntry(): Promise<void> {
    if (!this.vdb || !this.schema) return;
    try {
      await openDataEntry({
        mdiHost: this.layout.mdiHost, schema: this.schema, vdb: this.vdb,
        offset: this.tableWindows.size + this.designWindows.size,
        onSaved: () => { this.showDatabaseWindowCategory('table'); },
        onError: e => void this.showError(e),
      });
    } catch (e) {
      await this.showError(e);
    }
  }

  /** "Create table by using wizard". */
  private async openTableWizard(): Promise<void> {
    if (!this.vdb || !this.schema) return;
    try {
      await openTableWizard({
        doc: this.layout.mdiHost.ownerDocument, schema: this.schema,
        onCreated: (name, view) => {
          this.showDatabaseWindowCategory('table');
          if (view === 'design') void this.openDesign(name); else void this.open('table', name);
        },
      });
    } catch (e) {
      await this.showError(e);
    }
  }

  /** Table Design for `name` (null: a new table); a design window already open for it comes to the front. */
  private async openDesign(name: string | null, bounds?: Bounds): Promise<void> {
    if (!this.vdb || !this.schema) return;
    const existing = name && [...this.designWindows].find(d => d.name.toLowerCase() === name.toLowerCase());
    if (existing) { existing.design.win.activate(); return; }
    try {
      const entry = { name: name ?? '', design: null as unknown as TableDesign };
      entry.design = await openTableDesign({
        mdiHost: this.layout.mdiHost, schema: this.schema, vdb: this.vdb, table: name,
        offset: this.tableWindows.size + this.designWindows.size,
        onSaved: (saved, fieldRenames) => {
          // an open datasheet shows the old design: renamed tables close it, otherwise it re-reads
          const old = entry.name && this.tableWindows.get(entry.name.toLowerCase());
          if (old && entry.name.toLowerCase() !== saved.toLowerCase()) old.win.close();
          else if (old) void old.refresh().catch(e => this.showError(e));
          entry.name = saved;
          void this.fieldsRenamed(saved, fieldRenames);
          this.showDatabaseWindowCategory('table');
          this.refreshRelationships();
        },
        openDatasheet: n => this.switchView(entry.design.win, b => this.open('table', n, b)),
        onError: e => void this.showError(e),
      });
      if (bounds) applyBounds(entry.design.win.el, bounds);
      this.designWindows.add(entry);
      const prev = entry.design.win.onClose;
      entry.design.win.onClose = () => {
        const ok = prev ? prev() : true;
        if (ok !== false) this.designWindows.delete(entry);
        return ok;
      };
    } catch (e) {
      await this.showError(e);
    }
  }

  /** Table Design saved renamed fields: queries, forms and reports that use them follow (Name AutoCorrect). */
  private async fieldsRenamed(table: string, renames: Array<[string, string]>): Promise<void> {
    if (!this.vdb || !renames.length) return;
    try {
      for (const [from, to] of renames) {
        await this.queries?.renameFieldReferences(table, from, to);
        await renameFieldInObjects(this.vdb, table, from, to);
      }
    } catch (e) {
      await this.showError(e);
    }
  }

  /**
   * Table Design's Datasheet View button and the datasheet's Design View: the other view takes the place of this window
   * (the caller has saved what needed saving; a window that refuses to close keeps things as they are).
   */
  private switchView(win: MdiWindow, open: (bounds: Bounds) => Promise<void>): void {
    const bounds = boundsOf(win.el);
    win.close();
    if (win.el.isConnected) return;
    void open(bounds);
  }

  /** The Relationships window (one per database). */
  private async showRelationships(): Promise<void> {
    if (!this.vdb || !this.schema) return;
    if (this.relationships) { this.relationships.win.activate(); return; }
    const schema = this.schema;
    try {
      const w = await openRelationshipsWindow({
        mdiHost: this.layout.mdiHost, api: new RelationshipStore(this.vdb, schema),
        tables: () => schema.tableNames(), tableDef: n => schema.get(n),
        openDesign: n => void this.openDesign(n),
        onError: e => void this.showError(e),
      });
      this.relationships = w;
      const prev = w.win.onClose;
      w.win.onClose = () => {
        const ok = prev ? prev() : true;
        if (ok !== false && this.relationships === w) this.relationships = null;
        return ok;
      };
    } catch (e) {
      await this.showError(e);
    }
  }

  private refreshRelationships(): void {
    void this.relationships?.refresh().catch(e => this.showError(e));
  }

  private closeTableWindow(name: string): void {
    if (!name) return;
    this.tableWindows.get(name.toLowerCase())?.win.close();
    for (const d of [...this.designWindows]) if (d.name.toLowerCase() === name.toLowerCase()) d.design.win.close();
  }

  private showDatabaseWindowCategory(cat: Category): void {
    if (this.dbWindow?.currentCategory === cat) void this.dbWindow.refresh();
  }

  private async remove(cat: Category, name: string): Promise<void> {
    if (!this.vdb) return;
    if (cat === 'module') return this.workspace.deleteModule(name);
    if (cat === 'table') {
      this.closeTableWindow(name);
      await this.schema!.drop(name);
      this.refreshRelationships();
      await this.queries?.refreshViews();
      return;
    }
    if (cat === 'query') {
      for (const d of [...this.queryDesigns]) if (d.name.toLowerCase() === name.toLowerCase()) d.design.win.close();
      await this.queries!.remove(name);
      return;
    }
    if (cat === 'form') this.forms.removed(name);
    if (cat === 'report') { this.reports.removed(name); this.workspace.closeFormModule(name, 'report'); }
    await this.vdb.deleteObject(cat, name);
  }

  private async rename(cat: Category, from: string, to: string): Promise<void> {
    if (!this.vdb) return;
    if (cat === 'module') return this.workspace.renameModule(from, to);
    if (cat === 'table') {
      this.closeTableWindow(from);
      await this.schema!.rename(from, to);
      this.refreshRelationships();
      await this.queries?.renameReferences(from, to);
      await renameTableInObjects(this.vdb, from, to);
      return;
    }
    if (cat === 'query') {
      for (const d of [...this.queryDesigns]) if (d.name.toLowerCase() === from.toLowerCase()) d.design.win.close();
      await this.queries!.rename(from, to);
      return;
    }
    if (cat === 'form') await this.workspace.flush();
    await this.vdb.renameObject(cat, from, to);
    if (cat === 'form') this.forms.renamed(from, to);
    if (cat === 'report') { this.reports.renamed(from, to); this.workspace.renameFormModule(from, to, 'report'); }
  }

  /** File > Get External Data / Export (src/importExport): what they add shows up in the Database Window. */
  private async importExport(run: (ctx: ImportExportContext) => Promise<void>): Promise<void> {
    if (!this.vdb || !this.schema || !this.queries) return;
    await run({
      doc: this.doc, backend: this.backend, vdbApi: this.vdbApi, vdb: this.vdb, schema: this.schema, queries: this.queries,
      selection: () => (this.dbWindow?.selectedName ? { cat: this.dbWindow.currentCategory, name: this.dbWindow.selectedName } : null),
      askParameter: async name => {
        const v = await inputBox98(this.doc, { prompt: name, title: 'Enter Parameter Value', defaultText: '' });
        return v === '' ? null : v;
      },
      changed: (kinds: Set<Changed>) => {
        for (const k of kinds) this.showDatabaseWindowCategory(k);
        if (kinds.has('table')) this.refreshRelationships();
        if (kinds.has('module')) void this.workspace.load(this.vdb!).catch(e => this.showError(e));
      },
      showError: e => this.showError(e),
    });
  }

  private async notYet(what: string): Promise<void> {
    await messageBox98(this.doc, { prompt: `${what} is not built yet.`, title: APP, buttons: 64 });
  }

  private async about(): Promise<void> {
    await showDialog98(this.doc, {
      title: 'About VibeDB',
      content: h('div', { class: 'vdb-about' },
        h('div', { class: 'vdb-about-title' }, 'VibeDB'),
        h('div', {}, `Version ${__VIBEDB_VERSION__}`),
        h('div', {}, `Language engine: VibeBasic ${__APP_VERSION__} (MIT)`),
        h('div', {}, 'Released under the MIT License.')),
      buttons: [{ label: 'OK', value: 'ok', default: true, cancel: true }],
    });
  }
}
