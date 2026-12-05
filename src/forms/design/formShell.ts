// The main window's side of forms in design: open Form Design windows, new forms (blank, Form Wizard, AutoForm), and
// keeping them in step with renames, deletes and the code windows of their modules.

import { nextName, type VdbFile } from '../../db/vdbFile';
import type { QueryStore } from '../../query/queryStore';
import { RelationshipStore } from '../../schema/relationships';
import type { SchemaStore } from '../../schema/schemaStore';
import type { VbaWorkspace } from '../../vba/vbaWorkspace';
import { serializeForm, type FormDef } from '../formModel';
import { buildForm, type DesignField } from './designOps';
import { openFormDesign, type FormDesign, type FormDesignApi } from './formDesign';
import { chooseSource, formWizard } from './formWizard';

export interface FormShellHost {
  mdiHost: HTMLElement;
  vdb(): VdbFile | null;
  schema(): SchemaStore | null;
  queries(): QueryStore | null;
  workspace: VbaWorkspace;
  /** How many MDI windows are open (cascading new ones). */
  offset(): number;
  /** The Form view of a saved form, when the form runtime provides one. */
  formView(): ((name: string) => unknown) | null;
  /** The Database Window should re-read its form list. */
  formsChanged(): void;
  /** The Query Builder (Query Design on `sql`): the SQL the user applied when it closed, or null. */
  queryBuilder(sql: string): Promise<string | null>;
  /** Opens a saved query in Query Design. */
  openQuery(name: string): void;
  showError(e: unknown): void;
}

/** The fields a form can bind to: a table's (with captions, sizes and lookups) or a saved query's columns. */
export async function designFields(schema: SchemaStore, queries: QueryStore, source: string): Promise<DesignField[]> {
  const t = await schema.get(source);
  if (t) return t.fields.map(f => ({ name: f.name, type: f.type, caption: f.caption, size: f.size, format: f.format, lookup: f.lookup }));
  return (await queries.fields(source).catch(() => [])).map(f => ({ name: f.name, type: f.type }));
}

export class FormDesigns {
  private open = new Set<FormDesign>();

  constructor(private readonly host: FormShellHost) {}

  get windows(): readonly FormDesign[] { return [...this.open]; }

  private api(): FormDesignApi {
    const vdb = this.host.vdb(), schema = this.host.schema(), queries = this.host.queries();
    if (!vdb || !schema || !queries) throw new Error('No database is open.');
    return {
      sources: () => queries.sources(),
      fields: source => designFields(schema, queries, source),
      load: async name => (await vdb.getObject('form', name))?.data ?? null,
      save: (name, json) => vdb.saveObject('form', name, json),
      relationships: async () => (await new RelationshipStore(vdb, schema).list())
        .flatMap(r => r.fields.map(f => [r.table, f.field, r.foreignTable, f.foreignField] as [string, string, string, string])),
      formNames: async () => (await vdb.objects('form')).map(o => o.name),
    };
  }

  private find(name: string): FormDesign | undefined {
    return [...this.open].find(d => d.name?.toLowerCase() === name.toLowerCase());
  }

  /** Form Design for `name` (null: a new form, blank or `initial`); an open one comes to the front. */
  async design(name: string | null, initial?: FormDef, defaultName?: string): Promise<FormDesign | null> {
    if (!this.host.vdb()) return null;
    const existing = name ? this.find(name) : undefined;
    if (existing) { existing.win.activate(); return existing; }
    const ws = this.host.workspace;
    try {
      const d = await openFormDesign({
        mdiHost: this.host.mdiHost, api: this.api(), name, initial, defaultName, offset: this.host.offset(),
        code: {
          open: (form, code, proc) => { void ws.openFormModule(form, code, proc).catch(e => this.host.showError(e)); },
          live: form => ws.formModuleCode(form),
          saved: (form, code) => ws.formModuleSaved(form, code),
        },
        formView: n => {
          const fv = this.host.formView();
          if (!fv) return false;
          if (n) void Promise.resolve(fv(n)).catch(e => this.host.showError(e));
          return true;
        },
        queryBuilder: sql => this.host.queryBuilder(sql),
        openQuery: n => this.host.openQuery(n),
        onSaved: () => this.host.formsChanged(),
        onError: e => this.host.showError(e),
      });
      this.open.add(d);
      const prev = d.win.onClose;
      d.win.onClose = () => {
        const ok = prev ? prev() : true;
        if (ok !== false) this.open.delete(d);
        return ok;
      };
      return d;
    } catch (e) {
      this.host.showError(e);
      return null;
    }
  }

  /** A free form name based on `base` ("Customers", "Customers1" ...). */
  private async freeName(base: string): Promise<string> {
    const taken = (await this.host.vdb()!.objects('form')).map(o => o.name);
    const clean = base.replace(/[.!`[\]]/g, '').trim() || 'Form';
    return taken.some(n => n.toLowerCase() === clean.toLowerCase()) ? nextName(clean, taken) : clean;
  }

  /** Create form by using wizard. */
  async wizard(source?: string): Promise<void> {
    const vdb = this.host.vdb();
    if (!vdb) return;
    const api = this.api();
    const r = await formWizard(this.host.mdiHost.ownerDocument, api, source);
    if (!r) return;
    const def = buildForm({ recordSource: r.source, fields: r.fields, layout: r.layout, title: r.title });
    const name = await this.freeName(r.title);
    await vdb.saveObject('form', name, serializeForm(def));
    this.host.formsChanged();
    const fv = this.host.formView();
    if (r.open === 'form' && fv) await fv(name);
    else await this.design(name);
  }

  /** Insert > AutoForm: a columnar form over `source` (asked for when not given). */
  async autoForm(source?: string | null): Promise<void> {
    const vdb = this.host.vdb(), schema = this.host.schema(), queries = this.host.queries();
    if (!vdb || !schema || !queries) return;
    const src = source ?? (await chooseSource(this.host.mdiHost.ownerDocument, await queries.sources()));
    if (!src) return;
    const fields = await designFields(schema, queries, src);
    const def = buildForm({ recordSource: src, fields, layout: 'columnar' });
    const name = await this.freeName(src);
    const fv = this.host.formView();
    if (fv) {
      // the runtime opens saved forms
      await vdb.saveObject('form', name, serializeForm(def));
      this.host.formsChanged();
      await fv(name);
      return;
    }
    await this.design(null, def, name);
  }

  /** The Database Window renamed a form. */
  renamed(from: string, to: string): void {
    this.find(from)?.renamed(to);
    this.host.workspace.renameFormModule(from, to);
  }

  /** The Database Window is deleting a form: its windows close without asking. */
  removed(name: string): void {
    const d = this.find(name);
    if (d) { this.open.delete(d); d.win.onClose = () => true; d.win.close(); d.dispose(); }
    this.host.workspace.closeFormModule(name);
  }

  /** A code window saved a form module. */
  codeChanged(formName: string, code: string): void {
    this.find(formName)?.codeChanged(code);
  }

  /** Closing the database: every form design with unsaved changes asks Yes/No/Cancel; false when cancelled. */
  async confirmClose(): Promise<boolean> {
    for (const d of [...this.open]) {
      if (!d.dirty) continue;
      d.win.activate();
      if (!(await d.confirmClose())) return false;
    }
    return true;
  }

  closeAll(): void {
    for (const d of [...this.open]) { d.win.onClose = () => true; d.win.close(); d.dispose(); }
    this.open.clear();
  }
}
