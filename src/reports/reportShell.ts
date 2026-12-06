// The main window's side of reports: Print Preview windows, the Report Wizard, AutoReport (Columnar / Tabular), Export to
// PDF, and keeping open previews in step with renames and deletes. `openReport(name, view, where)` is what
// DoCmd.OpenReport calls (view: 'preview' | 'normal' (prints at once) | 'design').

import { inputBox98, messageBox98 } from '@vb/ui98/dialogs';
import type { Backend } from '@vb/backend/backend';
import { nextName, type VdbFile } from '../db/vdbFile';
import type { QueryStore } from '../query/queryStore';
import type { SchemaStore } from '../schema/schemaStore';
import { buildReport, type BuildField } from './build';
import { layoutReport, type ReportHooks, type ReportLayout } from './engine';
import { reportPdf } from './pdf';
import { openReportPreview, printLayout, type ReportPreview } from './preview';
import { CancelledError, fetchReportData } from './reportData';
import { parseReport, serializeReport, type ReportDef } from './reportModel';
import { chooseReportSource, reportWizard } from './reportWizard';

export type ReportView = 'preview' | 'normal' | 'design';

export interface ReportShellHost {
  mdiHost: HTMLElement;
  backend: Backend;
  vdb(): VdbFile | null;
  schema(): SchemaStore | null;
  queries(): QueryStore | null;
  offset(): number;
  reportsChanged(): void;
  showError(e: unknown): void;
  /** Event code for a report (phase 7 plugs Format / NoData in here). */
  hooks?(name: string, def: ReportDef): ReportHooks | undefined;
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
  private previews = new Set<{ name: string; preview: ReportPreview }>();

  constructor(private readonly host: ReportShellHost) {}

  get windows(): number { return this.previews.size; }

  private doc(): Document { return this.host.mdiHost.ownerDocument; }

  /** Lays report `def` out (fetching its records). Null when a parameter prompt was cancelled. */
  async run(name: string, def: ReportDef, where?: string): Promise<ReportLayout | null> {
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

  /** DoCmd.OpenReport and the Database Window: Print Preview (default), print at once ('normal') or Design view. */
  async openReport(name: string, view: ReportView = 'preview', where?: string): Promise<void> {
    if (view === 'design') { await this.design(name); return; }
    const def = await this.load(name);
    const existing = [...this.previews].find(p => p.name.toLowerCase() === name.toLowerCase());
    const layout = await this.run(name, def, where);
    if (!layout) return;
    if (layout.noData && layout.pages.length === 0) return;   // NoData cancelled it
    if (view === 'normal') { printLayout(this.doc(), layout); return; }
    if (existing && !where) { existing.preview.update(layout); existing.preview.win.activate(); return; }
    const entry = { name, preview: null as unknown as ReportPreview };
    entry.preview = openReportPreview({
      mdiHost: this.host.mdiHost, title: def.props.Caption || name, layout, offset: this.host.offset(),
      exportPdf: () => void this.exportPdf(entry.name, layout).catch(e => this.host.showError(e)),
      design: () => void this.design(entry.name),
    });
    this.previews.add(entry);
    const prev = entry.preview.win.onClose;
    entry.preview.win.onClose = () => {
      const ok = prev ? prev() : true;
      if (ok !== false) this.previews.delete(entry);
      return ok;
    };
  }

  /** Export to PDF: asks for a file name and writes it. */
  async exportPdf(name: string, layout?: ReportLayout): Promise<void> {
    const lay = layout ?? await this.run(name, await this.load(name));
    if (!lay) return;
    const path = await this.host.backend.showSaveDialog([{ name: 'PDF Document', extensions: ['pdf'] }], 'Export Report', '', `${name}.pdf`);
    if (!path) return;
    await this.host.backend.writeTextFile(/\.pdf$/i.test(path) ? path : `${path}.pdf`, reportPdf(lay, name));
  }

  /** Report Design is not built yet: says so (the report opens in Print Preview instead). */
  async design(name: string | null): Promise<void> {
    await messageBox98(this.doc(), {
      prompt: `Report Design view is not built yet.${name ? ' The report opens in Print Preview instead.' : ' Use the Report Wizard or AutoReport to make a report.'}`,
      title: 'VibeDB', buttons: 64,
    });
    if (name) await this.openReport(name, 'preview');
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
  }

  removed(name: string): void {
    for (const p of [...this.previews]) if (p.name.toLowerCase() === name.toLowerCase()) p.preview.win.close();
  }

  closeAll(): void {
    for (const p of [...this.previews]) p.preview.win.close();
    this.previews.clear();
  }
}

