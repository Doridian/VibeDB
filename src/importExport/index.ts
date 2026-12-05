// File > Get External Data > Import... and File > Export...: the flows that tie the file dialogs, the wizards and the
// import and export code to the open database. The shell hands over a context and gets told what changed.

import type { Backend, FileFilter } from '@vb/backend/backend';
import { messageBox98 } from '@vb/ui98/dialogs';
import { parseDbError, type DbQueryResult, type DbValue, type VdbApi } from '../backend/vdbApi';
import type { VdbFile } from '../db/vdbFile';
import type { QueryStore } from '../query/queryStore';
import { paramValue } from '../query/queryStore';
import type { SchemaStore } from '../schema/schemaStore';
import { readText } from './fileText';
import { askExportOptions, pickItems, type PickItem } from './ioDialogs';
import { hasTables, exportSqlite, resultToText } from './exportData';
import { importMdbTables, listMdbTables, openMdb } from './mdbImport';
import { importText } from './textImport';
import { runTextImportWizard } from './textImportWizard';
import { SourceDb, importFromSource, type SourceObject } from './vdbImport';

const TITLE = 'VibeDB';

export type Changed = 'table' | 'query' | 'form' | 'report' | 'module';

export interface ImportExportContext {
  doc: Document;
  backend: Backend;
  vdbApi: VdbApi;
  vdb: VdbFile;
  schema: SchemaStore;
  queries: QueryStore;
  /** The object selected in the Database Window, if any. */
  selection(): { cat: 'table' | 'query' | 'form' | 'report' | 'module'; name: string } | null;
  /** "Enter Parameter Value"; null when cancelled. */
  askParameter(name: string): Promise<string | null>;
  /** Objects were added to the database. */
  changed(kinds: Set<Changed>): void;
  showError(e: unknown): Promise<void>;
}

const TEXT_EXT = ['csv', 'txt', 'tab', 'asc'];
const MDB_EXT = ['mdb', 'accdb'];
const SQLITE_EXT = ['vdb', 'sqlite', 'sqlite3', 'db'];
const ext = (p: string) => (/\.([^.\\/]+)$/.exec(p)?.[1] ?? '').toLowerCase();
const base = (p: string) => p.split(/[\\/]/).pop() ?? p;
const msg = (ctx: ImportExportContext, prompt: string, buttons = 64) => messageBox98(ctx.doc, { prompt, title: TITLE, buttons });
const errText = (e: unknown) => parseDbError(e).message;

const IMPORT_FILTERS: FileFilter[] = [
  { name: 'All supported files', extensions: [...TEXT_EXT, ...MDB_EXT, ...SQLITE_EXT] },
  { name: 'Text Files', extensions: TEXT_EXT },
  { name: 'Microsoft Access', extensions: MDB_EXT },
  { name: 'VibeDB and SQLite', extensions: SQLITE_EXT },
  { name: 'All Files', extensions: ['*'] },
];

async function busy<T>(ctx: ImportExportContext, fn: () => Promise<T>): Promise<T> {
  ctx.doc.body.style.cursor = 'wait';
  try { return await fn(); } finally { ctx.doc.body.style.cursor = ''; }
}

/** File > Get External Data > Import...: asks for a file and imports it by its kind. */
export async function importExternalData(ctx: ImportExportContext): Promise<void> {
  const path = await ctx.backend.showOpenDialog(IMPORT_FILTERS, 'Import', '');
  if (!path) return;
  await importFile(ctx, path);
}

/** Imports the file at `path` (dispatching on its extension). */
export async function importFile(ctx: ImportExportContext, path: string): Promise<void> {
  try {
    const e = ext(path);
    if (MDB_EXT.includes(e)) await importAccess(ctx, path);
    else if (SQLITE_EXT.includes(e)) await importSqlite(ctx, path);
    else await importTextFile(ctx, path);
  } catch (e) {
    await ctx.showError(e);
  }
}

async function importTextFile(ctx: ImportExportContext, path: string): Promise<void> {
  const text = await readText(ctx.backend, path);
  const plan = await runTextImportWizard({ doc: ctx.doc, text, path, vdb: ctx.vdb, schema: ctx.schema });
  if (!plan) return;
  const r = await busy(ctx, () => importText(ctx.vdb, ctx.schema, plan));
  ctx.changed(new Set<Changed>(['table']));
  let prompt = `Finished importing file '${path}' to table '${r.table}'.`;
  if (r.failed) prompt += `\n\n${r.failed} row${r.failed === 1 ? '' : 's'} could not be imported. The reasons are in the table '${r.errorsTable}'.`;
  await msg(ctx, prompt, r.failed ? 48 : 64);
}

async function importAccess(ctx: ImportExportContext, path: string): Promise<void> {
  const src = await busy(ctx, async () => openMdb(await ctx.backend.readBinaryFile(path)));
  const tables = listMdbTables(src);
  if (!tables.length) { await msg(ctx, `'${base(path)}' has no tables to import.`); return; }
  const picked = await pickItems(ctx.doc, {
    title: 'Import Objects', items: tables.map(t => ({ key: t.name, label: t.name, detail: `${t.rows} rows`, group: undefined })),
    text: 'Choose the tables to import. (Queries, forms, reports and macros of an Access database are not imported.)',
  });
  if (!picked) return;
  const out = await busy(ctx, () => importMdbTables(src, picked, ctx.schema, ctx.vdb));
  ctx.changed(new Set<Changed>(['table']));
  const lines: string[] = [];
  if (out.done.length) lines.push(`Imported ${out.done.length} table${out.done.length === 1 ? '' : 's'}: ${out.done.map(d => `${d.table} (${d.rows} rows)`).join(', ')}.`);
  for (const d of out.done.filter(x => x.skipped.length)) lines.push(`Columns not imported from '${d.table}': ${d.skipped.join(', ')}.`);
  for (const f of out.failed) lines.push(`'${f.name}' could not be imported: ${f.error}`);
  await msg(ctx, lines.join('\n\n'), out.failed.length ? 48 : 64);
}

const KIND_GROUP: Record<string, string> = { query: 'Queries', form: 'Forms', report: 'Reports', module: 'Modules' };

async function importSqlite(ctx: ImportExportContext, path: string): Promise<void> {
  let src: SourceDb;
  try {
    src = await SourceDb.open(ctx.vdbApi, path);
  } catch (e) {
    await msg(ctx, `'${base(path)}' is not a SQLite or VibeDB database (${errText(e)}).`, 16);
    return;
  }
  try {
    const tables = await src.tables();
    const objects = await src.objects();
    if (!tables.length && !objects.length) { await msg(ctx, `'${base(path)}' has nothing to import.`); return; }
    const items: PickItem[] = [
      ...tables.map(t => ({ key: `t:${t.name}`, label: t.name, detail: `${t.rows} rows`, group: 'Tables' })),
      ...(['query', 'form', 'report', 'module'] as const).flatMap(k => objects.filter(o => o.kind === k).map(o => ({ key: `o:${k}:${o.name}`, label: o.name, group: KIND_GROUP[k] }))),
    ];
    const picked = await pickItems(ctx.doc, {
      title: 'Import Objects', items,
      text: src.isVdb ? 'Choose the tables and other objects to import.' : 'Choose the tables to import.',
    });
    if (!picked) return;
    const names = picked.filter(k => k.startsWith('t:')).map(k => k.slice(2));
    const objs: SourceObject[] = picked.filter(k => k.startsWith('o:')).map(k => {
      const rest = k.slice(2);
      const i = rest.indexOf(':');
      return { kind: rest.slice(0, i) as SourceObject['kind'], name: rest.slice(i + 1) };
    });
    const out = await busy(ctx, () => importFromSource(src, names, objs, ctx.schema, ctx.vdb));
    if (out.objects.some(o => o.kind === 'query')) await ctx.queries.refreshViews().catch(() => {});
    ctx.changed(new Set<Changed>([...out.tables.length ? ['table' as const] : [], ...out.objects.map(o => o.kind)]));
    const lines: string[] = [];
    if (out.tables.length) lines.push(`Imported ${out.tables.length} table${out.tables.length === 1 ? '' : 's'}: ${out.tables.map(d => `${d.table} (${d.rows} rows)`).join(', ')}.`);
    if (out.objects.length) lines.push(`Imported ${out.objects.length} other object${out.objects.length === 1 ? '' : 's'}: ${out.objects.map(o => o.name).join(', ')}.`);
    for (const f of out.failed) lines.push(`'${f.name}' could not be imported: ${f.error}`);
    await msg(ctx, lines.join('\n\n'), out.failed.length ? 48 : 64);
  } finally {
    await src.close().catch(() => {});
  }
}

// -- export -----------------------------------------------------------------------------------------------------------

const sqlLiteral = (v: DbValue): string => (v === null || typeof v === 'object' ? 'NULL' : typeof v === 'number' ? String(v) : `'${v.replace(/'/g, "''")}'`);

/** The rows of a table or saved select/crosstab query (asking for its parameters). Null when a parameter prompt is cancelled. */
async function readSource(ctx: ImportExportContext, cat: 'table' | 'query', name: string): Promise<DbQueryResult | null> {
  if (cat === 'table') return ctx.vdb.query(`SELECT * FROM "${name.replace(/"/g, '""')}"`);
  const q = await ctx.queries.get(name);
  if (!q) throw new Error(`3011|The query '${name}' does not exist.`);
  const { translation: t, params } = await ctx.queries.prepare(q.sql);
  const values: DbValue[] = [];
  for (const p of params) {
    const text = await ctx.askParameter(p);
    if (text === null) return null;
    values.push(paramValue(text));
  }
  if (t.kind === 'select' || t.kind === 'union') return ctx.vdb.query(t.sql, values);
  if (t.kind === 'crosstab') {
    const plan = t.crosstab!;
    const headings = plan.fixed ?? (await ctx.vdb.query(plan.valuesSql!, values)).rows.map(r => sqlLiteral(r[0]));
    return ctx.vdb.query(plan.build(headings.length ? headings : ['NULL']), values);
  }
  throw new Error(`3219|'${name}' is an action query. Only queries that return records can be exported to text.`);
}

/** File > Export...: the selected table or query as text, or the whole database as a SQLite file. */
export async function exportSelected(ctx: ImportExportContext): Promise<void> {
  const sel = ctx.selection();
  const object = sel && (sel.cat === 'table' || sel.cat === 'query') ? sel : null;
  const filters: FileFilter[] = [
    ...(object ? [{ name: 'Text Files (*.csv)', extensions: ['csv', 'txt'] }] : []),
    { name: 'SQLite Database (*.sqlite)', extensions: ['sqlite', 'db', 'sqlite3'] },
  ];
  const title = object ? `Export '${object.name}' To` : `Export '${ctx.vdb.name}' To a SQLite Database`;
  const path = await ctx.backend.showSaveDialog(filters, title, '', object ? `${object.name}.csv` : `${ctx.vdb.name}.sqlite`);
  if (!path) return;
  try {
    if (SQLITE_EXT.includes(ext(path)) && ext(path) !== 'vdb') await exportDatabase(ctx, path);
    else if (object) await exportText(ctx, object.cat as 'table' | 'query', object.name, path);
    else await msg(ctx, 'Select a table or query in the Database Window to export it as text. To export the whole database, save it as a .sqlite file.', 48);
  } catch (e) {
    await ctx.showError(e);
  }
}

async function exportText(ctx: ImportExportContext, cat: 'table' | 'query', name: string, path: string): Promise<void> {
  const opts = await askExportOptions(ctx.doc, `'${name}'`);
  if (!opts) return;
  const rows = await busy(ctx, () => readSource(ctx, cat, name));
  if (!rows) return;
  await ctx.backend.writeTextFile(path, resultToText(rows, opts));
  await msg(ctx, `Finished exporting ${rows.rows.length} row${rows.rows.length === 1 ? '' : 's'} of '${name}' to '${path}'.`);
}

async function exportDatabase(ctx: ImportExportContext, path: string): Promise<void> {
  if (await hasTables(ctx.vdbApi, path)) {
    const yes = await messageBox98(ctx.doc, { prompt: `'${base(path)}' already contains a database. Replace its tables with a copy of '${ctx.vdb.name}'?`, title: TITLE, buttons: 4 + 32 + 256 });
    if (yes !== 6) return;
  }
  const r = await busy(ctx, () => exportSqlite(ctx.vdb, ctx.vdbApi, path));
  await msg(ctx, `Exported ${r.tables} table${r.tables === 1 ? '' : 's'} (${r.rows} rows) and ${r.views} view${r.views === 1 ? '' : 's'} to '${path}'.\n\nThe file is plain SQLite: it holds none of VibeDB's own tables, forms, reports or modules. Saved select queries without parameters are views.`);
}
