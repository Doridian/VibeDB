// The main window's side of reports: Print Preview windows, the Report Wizard, AutoReport (Columnar / Tabular), Export to
// PDF, and keeping open previews in step with renames and deletes. `openReport(name, view, where)` is what
// DoCmd.OpenReport calls (view: 'preview' | 'normal' (prints at once) | 'design').

import { inputBox98, messageBox98, vbYes } from '@vb/ui98/dialogs';
import type { FormDef } from '../forms/formModel';
import { openFormDesign, type FormCodeLink, type FormDesign } from '../forms/design/formDesign';
import { REPORT_FLAVOR } from './design/reportFlavor';
import { sortingAndGrouping } from './design/sortingGrouping';
import type { Backend } from '@vb/backend/backend';
import { nextName, type VdbFile } from '../db/vdbFile';
import type { QueryStore } from '../query/queryStore';
import type { SchemaStore } from '../schema/schemaStore';
import { buildReport, type BuildField } from './build';
import { Null, type VBValue } from '@vb/lang/values';
import { layoutReport, layoutReportAsync, type ReportHooks, type ReportLayout } from './engine';
import { ReportObject, type ReportEvents } from './reportObject';
import { reportPdf } from './pdf';
import { openReportPreview, printLayout, type ReportPreview } from './preview';
import { CancelledError, fetchReportData } from './reportData';
import { applyGrouping, groupingLosses, parseReport, serializeReport, type ReportDef } from './reportModel';
import { chooseReportSource, reportWizard } from './reportWizard';

export type ReportView = 'preview' | 'normal' | 'design';

export interface OpenReportOptions { where?: string; openArgs?: VBValue; windowMode?: number }

interface PreviewEntry { name: string; preview: ReportPreview; rep: ReportObject }

export interface ReportShellHost {
  mdiHost: HTMLElement;
  backend: Backend;
  vdb(): VdbFile | null;
  schema(): SchemaStore | null;
  queries(): QueryStore | null;
  offset(): number;
  reportsChanged(): void;
  showError(e: unknown): void;
  /** Plain hooks for a report without a program (tests). */
  hooks?(name: string, def: ReportDef): ReportHooks | undefined;
  /** Runs `body` with the events of the report's module in the program (null: no code runs); its result is returned. */
  withCode?(rep: ReportObject, body: (ev: ReportEvents | null) => Promise<boolean>): Promise<boolean>;
  /** Report Design: the report modules (Report_<name>) in code windows. */
  code?: FormCodeLink;
  /** The Query Builder behind RecordSource; the SQL applied, or null. */
  queryBuilder?(sql: string): Promise<string | null>;
  openQuery?(name: string): void;
}

/** The fields of a table or saved query for the wizard (captions, types, formats). */
export async function reportFields(schema: SchemaStore, queries: QueryStore, source: string): Promise<BuildField[]> {
  const t = await schema.get(source);
  if (t) return t.fields.map(f => ({ name: f.name, caption: f.caption, type: f.type, format: f.format, size: f.size, ...(typeof f.decimalPlaces === 'number' ? { decimalPlaces: f.decimalPlaces } : {}) }));
  const { resultColumns } = await import('../query/resultColumns');
  const q = await queries.get(source);
  const looks = q ? await resultColumns(q.sql, schema, queries).catch(() => undefined) : undefined;
  return (await queries.fields(source).catch(() => [])).map(f => {
    const look = looks?.byName[f.name.toLowerCase()];
    return { name: f.name, type: look?.type ?? f.type, ...(look?.format ? { format: look.format } : {}), ...(look?.caption ? { caption: look.caption } : {}) };
  });
}

export class ReportShell {
  private previews = new Set<PreviewEntry>();
  private designs = new Set<FormDesign>();

  constructor(private readonly host: ReportShellHost) {}

  get windows(): number { return this.previews.size + this.designs.size; }

  /** The open Report Design windows. */
  get designWindows(): readonly FormDesign[] { return [...this.designs]; }

  private doc(): Document { return this.host.mdiHost.ownerDocument; }

  /** Lays report `def` out (fetching its records), with the report's event code when given. Null when a parameter
   *  prompt was cancelled. */
  async run(name: string, def: ReportDef, where?: string, ev?: ReportEvents | null): Promise<ReportLayout | null> {
    const vdb = this.host.vdb(), schema = this.host.schema(), queries = this.host.queries();
    if (!vdb || !schema || !queries) return null;
    try {
      const data = await fetchReportData({
        vdb, schema, queries,
        askParameter: async n => {
          const v = await inputBox98(this.doc(), { prompt: n, title: 'Enter Parameter Value', defaultText: '' });
          return v === '' ? null : v;
        },
      }, def, where);
      if (ev) return await layoutReportAsync(def, data, { hooks: ev.hooks, live: ev.report.live });
      return layoutReport(def, data, { hooks: this.host.hooks?.(name, def) });
    } catch (e) {
      if (e instanceof CancelledError) return null;
      throw e;
    }
  }

  private async load(name: string): Promise<ReportDef> {
    const o = await this.host.vdb()?.getObject('report', name);
    if (!o) throw new Error(`2103|The report name '${name}' you entered in either the property sheet or macro is misspelled or refers to a report that doesn't exist.`);
    return parseReport(o.data);
  }

  /**
   * Opens report `name` with its event code (Open, NoData, Format/Print, Page, Close) and hands the layout to `sink`.
   * False when the report did not open: Open or NoData cancelled it, or a parameter prompt was cancelled.
   */
  private async render(name: string, opts: OpenReportOptions, sink: (layout: ReportLayout, rep: ReportObject, ev: ReportEvents | null) => Promise<void>): Promise<boolean> {
    const def = await this.load(name);
    const rep = new ReportObject(name, def, opts.openArgs ?? Null);
    const body = async (ev: ReportEvents | null): Promise<boolean> => {
      let handed = false;
      try {
        if (ev && !(await ev.open())) return false;
        const layout = await this.run(name, rep.def, opts.where, ev);
        if (!layout || (layout.noData && layout.pages.length === 0)) return false;   // NoData cancelled it
        handed = true;
        await sink(layout, rep, ev);
        return true;
      } finally {
        if (!handed) ev?.finish();
      }
    };
    return this.host.withCode ? this.host.withCode(rep, body) : body(null);
  }

  /** DoCmd.OpenReport and the Database Window: Print Preview (default), print at once ('normal') or Design view.
   *  False when the report did not open (Open or NoData cancelled it). */
  async openReport(name: string, view: ReportView = 'preview', where?: string, opts: Omit<OpenReportOptions, 'where'> = {}): Promise<boolean> {
    if (view === 'design') { await this.design(name); return true; }
    const existing = [...this.previews].find(p => p.name.toLowerCase() === name.toLowerCase());
    if (existing && !where && view === 'preview') { existing.preview.win.activate(); return true; }
    if (existing && view === 'preview') existing.preview.win.close();
    return this.render(name, { ...opts, ...(where ? { where } : {}) }, async (layout, rep, ev) => {
      if (view === 'normal') {
        printLayout(this.doc(), layout);
        await ev?.close();
        return;
      }
      const entry: PreviewEntry = { name, preview: null as unknown as ReportPreview, rep };
      entry.preview = openReportPreview({
        mdiHost: this.host.mdiHost, title: rep.def.props.Caption || name, layout, offset: this.host.offset(),
        exportPdf: () => void this.exportPdf(entry.name, layout).catch(e => this.host.showError(e)),
        design: () => { entry.preview.win.close(); void this.design(entry.name); },
      });
      rep.isOpen = true;
      this.previews.add(entry);
      const prev = entry.preview.win.onClose;
      entry.preview.win.onClose = () => {
        const ok = prev ? prev() : true;
        if (ok !== false && this.previews.delete(entry)) {
          rep.isOpen = false;
          void ev?.close().catch(e => this.host.showError(e));
        }
        return ok;
      };
      await ev?.activate();
    });
  }

  /** The reports open in Print Preview (Reports!). */
  openReports(): ReportObject[] { return [...this.previews].map(p => p.rep); }

  /** DoCmd.Close acReport. */
  closeReport(name: string): void {
    for (const p of [...this.previews]) if (p.name.toLowerCase() === name.toLowerCase()) p.preview.win.close();
  }

  /** DoCmd.OutputTo acOutputReport, acFormatPDF: the report (with its event code) written to `path`. */
  async outputPdf(name: string, path: string): Promise<void> {
    await this.render(name, {}, async (layout, _rep, ev) => {
      try {
        await this.host.backend.writeTextFile(/\.pdf$/i.test(path) ? path : `${path}.pdf`, reportPdf(layout, name));
      } finally {
        await ev?.close();
      }
    });
  }

  /** Export to PDF: asks for a file name and writes it. */
  async exportPdf(name: string, layout?: ReportLayout): Promise<void> {
    const lay = layout ?? await this.run(name, await this.load(name));
    if (!lay) return;
    const path = await this.host.backend.showSaveDialog([{ name: 'PDF Document', extensions: ['pdf'] }], 'Export Report', '', `${name}.pdf`);
    if (!path) return;
    await this.host.backend.writeTextFile(/\.pdf$/i.test(path) ? path : `${path}.pdf`, reportPdf(lay, name));
  }

  private findDesign(name: string): FormDesign | undefined {
    return [...this.designs].find(d => d.name?.toLowerCase() === name.toLowerCase());
  }

  /** Report Design for `name` (null: a new report, blank or `initial`); an open one comes to the front. */
  async design(name: string | null, initial?: ReportDef): Promise<FormDesign | null> {
    const vdb = this.host.vdb(), schema = this.host.schema(), queries = this.host.queries();
    if (!vdb || !schema || !queries) return null;
    const existing = name ? this.findDesign(name) : undefined;
    if (existing) { existing.win.activate(); return existing; }
    const d = await openFormDesign({
      mdiHost: this.host.mdiHost, name, offset: this.host.offset(), flavor: REPORT_FLAVOR,
      ...(initial ? { initial: initial as unknown as FormDef } : {}),
      api: {
        sources: () => queries.sources(),
        fields: async s => (await reportFields(schema, queries, s)).map(f => ({ name: f.name, type: f.type, ...(f.caption ? { caption: f.caption } : {}), ...(f.format ? { format: f.format } : {}) })),
        load: async n => (await vdb.getObject('report', n))?.data ?? null,
        save: async (n, json) => { await vdb.saveObject('report', n, json); },
        formNames: async () => (await vdb.objects('report')).map(o => o.name),
      },
      ...(this.host.code ? { code: this.host.code } : {}),
      formView: n => { if (n) void this.openReport(n, 'preview').catch(e => this.host.showError(e)); return true; },
      ...(this.host.queryBuilder ? { queryBuilder: (sql: string) => this.host.queryBuilder!(sql) } : {}),
      ...(this.host.openQuery ? { openQuery: (n: string) => this.host.openQuery!(n) } : {}),
      viewItems: w => [{ label: '&Sorting and Grouping...', action: () => void this.sortingAndGrouping(w).catch(e => this.host.showError(e)) }],
      onSaved: () => this.host.reportsChanged(),
      onError: e => this.host.showError(e),
    });
    this.designs.add(d);
    const prev = d.win.onClose;
    d.win.onClose = () => {
      const ok = prev ? prev() : true;
      if (ok !== false) this.designs.delete(d);
      return ok;
    };
    return d;
  }

  /** View > Sorting and Grouping in Report Design. */
  async sortingAndGrouping(w: FormDesign): Promise<void> {
    const def = w.def as unknown as ReportDef;
    const rows = await sortingAndGrouping(this.doc(), def.groups, w.fieldNames);
    if (!rows) return;
    const lost = groupingLosses(def, rows);
    if (lost && await messageBox98(this.doc(), { prompt: 'Deleting this group section will delete all the controls in it. Do you want to continue?', title: 'VibeDB', buttons: 4 + 48 }) !== vbYes) return;
    w.change(() => applyGrouping(def, rows));
  }

  /** A code window saved a report module: an open designer keeps that text. */
  codeChanged(name: string, code: string): void { this.findDesign(name)?.codeChanged(code); }

  /** Closing the database: every report design with unsaved changes asks Yes/No/Cancel; false when cancelled. */
  async confirmClose(): Promise<boolean> {
    for (const d of [...this.designs]) {
      if (!d.dirty) continue;
      d.win.activate();
      if (!(await d.confirmClose())) return false;
    }
    return true;
  }

  private async freeName(base: string): Promise<string> {
    const taken = (await this.host.vdb()!.objects('report')).map(o => o.name);
    const clean = base.replace(/[.!`[\]]/g, '').trim() || 'Report';
    return taken.some(n => n.toLowerCase() === clean.toLowerCase()) ? nextName(clean, taken) : clean;
  }

  /** Saves a new report under a free name based on `base`, then previews it. */
  async saveAndPreview(base: string, def: ReportDef): Promise<string> {
    const name = await this.freeName(base);
    await this.host.vdb()!.saveObject('report', name, serializeReport(def));
    this.host.reportsChanged();
    await this.openReport(name, 'preview');
    return name;
  }

  /** Create report by using wizard. */
  async wizard(source?: string): Promise<void> {
    const schema = this.host.schema(), queries = this.host.queries();
    if (!schema || !queries) return;
    const r = await reportWizard(this.doc(), { sources: () => queries.sources(), fields: s => reportFields(schema, queries, s) }, source);
    if (!r) return;
    const def = buildReport(r.options);
    const name = await this.freeName(r.options.title);
    await this.host.vdb()!.saveObject('report', name, serializeReport(def));
    this.host.reportsChanged();
    if (r.open === 'design') await this.design(name);
    else await this.openReport(name, 'preview');
  }

  /** AutoReport: Columnar or Tabular over `source` (asked for when not given). */
  async autoReport(kind: 'columnar' | 'tabular', source?: string | null): Promise<void> {
    const schema = this.host.schema(), queries = this.host.queries();
    if (!schema || !queries) return;
    const src = source ?? await chooseReportSource(this.doc(), await queries.sources(), kind);
    if (!src) return;
    const fields = (await reportFields(schema, queries, src)).filter(f => f.type !== 'ole');
    const def = buildReport({ title: src, recordSource: src, fields, layout: kind, orientation: kind === 'tabular' && fields.length > 7 ? 'landscape' : 'portrait' });
    await this.saveAndPreview(src, def);
  }

  renamed(from: string, to: string): void {
    for (const p of this.previews) if (p.name.toLowerCase() === from.toLowerCase()) { p.name = to; p.preview.win.setTitle(to); }
    this.findDesign(from)?.renamed(to);
  }

  removed(name: string): void {
    for (const p of [...this.previews]) if (p.name.toLowerCase() === name.toLowerCase()) p.preview.win.close();
    const d = this.findDesign(name);
    if (d) { this.designs.delete(d); d.win.onClose = () => true; d.win.close(); d.dispose(); }
  }

  closeAll(): void {
    for (const p of [...this.previews]) p.preview.win.close();
    this.previews.clear();
    for (const d of [...this.designs]) { d.win.onClose = () => true; d.win.close(); d.dispose(); }
    this.designs.clear();
  }
}

