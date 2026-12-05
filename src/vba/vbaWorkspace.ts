// The code side of the open database: its standard modules in VibeBasic code windows, Run Sub, and the Immediate window.
//
// VibeBasic's code windows edit an IdeState's Project, so the workspace keeps one whose modules mirror the .vdb's module
// objects (item id `mod:<object id>`). Edits land in that Project at once; `flush` writes the changed ones back to the file
// (before a run, on Save, when the database closes, and every few seconds).

import type { Backend } from '@vb/backend/backend';
import { IdeState } from '@vb/ide/ideState';
import { openCodeWindow, getCodeWindow, type CodeEnv } from '@vb/ide/codeWindow';
import { newProject } from '@vb/model/controls';
import { listProcedures } from '@vb/model/procedures';
import type { ModuleDef, Project } from '@vb/model/types';
import { InlineFormHost } from '@vb/run/inlineFormHost';
import { messageBox98 } from '@vb/ui98/dialogs';
import type { BreakInfo } from '@vb/lang/host';
import { nextName, type VdbFile } from '../db/vdbFile';
import { AccessSession } from './accessSession';

/** The text of a new module. VibeBasic has no `Option Compare Database`; Explicit is the sensible default. */
export const NEW_MODULE_TEXT = 'Option Explicit\n\n';

const AUTOSAVE_MS = 3000;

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
  private vdb: VdbFile | null = null;
  /** The text last written to (or read from) the file, by item id. */
  private saved = new Map<string, string>();
  private session: AccessSession | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly env: CodeEnv;

  constructor(private readonly o: WorkspaceOptions) {
    this.env = { mdiHost: o.mdiHost };
  }

  get running(): boolean { return this.session !== null; }
  /** The running program (the Immediate window evaluates in it), or null. */
  get currentSession(): AccessSession | null { return this.session; }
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
    this.stop();
    if (this.vdb) await this.flush().catch(e => this.o.onError?.(e));
    this.vdb = null;
    this.saved.clear();
    this.ide.setProject(emptyProject('VibeDB'));
    this.o.onChange?.();
  }

  /** Writes every module whose text changed since it was last saved. */
  async flush(): Promise<void> {
    const vdb = this.vdb;
    if (!vdb) return;
    for (const m of this.ide.project.modules) {
      if (this.saved.get(m.id) === m.code) continue;
      await vdb.saveObject('module', m.name, m.code);
      this.saved.set(m.id, m.code);
    }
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

  private requireDb(): VdbFile {
    if (!this.vdb) throw new Error('No database is open.');
    return this.vdb;
  }

  /**
   * Run Sub (F5): the procedure the cursor is in when a module's code window is active; otherwise `Main` of the first
   * module that has one. The procedure must take no arguments. Resolves when the program has ended.
   */
  async run(): Promise<void> {
    if (this.session || !this.vdb) return;
    const target = this.runTarget();
    const doc = this.o.mdiHost.ownerDocument;
    if (!target) {
      await messageBox98(doc, { prompt: 'Place the cursor inside a Sub without arguments, or add a Sub Main to a module.', title: 'VibeDB', buttons: 48 });
      return;
    }
    await this.flush();
    const vdb = this.vdb;
    const host = new InlineFormHost(this.o.mdiHost, this.o.backend);
    let ended!: () => void;
    const done = new Promise<void>(r => { ended = r; });
    let session: AccessSession;
    let printed = false;
    try {
      session = new AccessSession(this.ide.project, host, {
        debugPrint: (t, nl) => {
          const imm = this.o.immediate?.();
          if (!imm) return;
          if (!printed) { printed = true; imm.show(); }   // the output shows without hunting for the window
          imm.print(t, nl);
        },
        onBreak: info => this.onBreak(info),
        onEnded: () => ended(),
        readFile: path => this.o.backend.readBinaryFile(path),
        appPath: vdb.path.replace(/[\\/][^\\/]*$/, ''),
        appName: vdb.name,
      }, { dbPath: vdb.path, dbName: vdb.path });
    } catch (e) {
      host.dispose?.();
      await messageBox98(doc, { prompt: `Compile error:\n\n${e instanceof Error ? e.message : String(e)}`, title: 'VibeDB', buttons: 16 });
      return;
    }
    this.session = session;
    this.ide.setMode('run');
    this.o.onChange?.();
    try {
      await session.runProcedure(target.module, target.proc);
      await done;
    } catch (e) {
      session.end();
      await messageBox98(doc, { prompt: `Could not run ${target.module}.${target.proc}:\n${e instanceof Error ? e.message : String(e)}`, title: 'VibeDB', buttons: 16 });
    } finally {
      this.session = null;
      host.dispose?.();
      this.ide.setMode('design');
      this.o.onChange?.();
    }
  }

  /** Run > Reset: ends the running program. */
  stop(): void { this.session?.end(); }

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

  /** An unhandled error's Debug button: show the line, then end (the full break mode comes with the debugger work). */
  private async onBreak(info: BreakInfo): Promise<'continue' | 'end'> {
    const m = this.byName(info.at.moduleName);
    if (m) {
      const win = openCodeWindow(this.ide, m.id, this.env);
      win.gotoLine(info.at.line);
    }
    return 'end';
  }
}

/** True when the Sub header on 1-based `line` has an empty parameter list. */
function takesNoArgs(code: string, line: number): boolean {
  const text = code.split(/\r?\n/)[line - 1] ?? '';
  const m = /\bSub\s+\w+\s*(\(([^)]*)\))?/i.exec(text);
  return !!m && (m[2] === undefined || m[2].trim() === '');
}
