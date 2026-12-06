// Builds a database from a reviewed Proposal through the same stores the designers use (SchemaStore, RelationshipStore,
// QueryStore). Nothing the model wrote is executed as SQL except saved queries that pass QueryStore.check (they are only
// compiled and stored, never run), and sample rows, which go in as bound parameters.

import type { DbValue } from '../backend/vdbApi';
import { parseDbError } from '../backend/vdbApi';
import type { VdbFile } from '../db/vdbFile';
import { QueryStore } from '../query/queryStore';
import { RelationshipStore } from '../schema/relationships';
import type { Relationship } from '../schema/relationshipTypes';
import { SchemaStore } from '../schema/schemaStore';
import { newField, type FieldDef, type IndexDef, type TableDef } from '../schema/types';
import type { Proposal, ProposedField, ProposedRelationship, ProposedTable } from './proposal';

export interface BuildReport {
  tables: string[];
  relationships: number;
  rows: number;
  queries: string[];
  /** Everything that was skipped or repaired while building. */
  messages: string[];
}

const lc = (s: string) => s.toLowerCase();
const QUERY_KINDS = new Set(['select', 'union', 'crosstab']);

export function fieldDefOf(p: ProposedField): FieldDef {
  const f: FieldDef = { ...newField(p.name, p.type) };
  if (p.type === 'text') f.size = p.size ?? f.size;
  if (p.type === 'number') f.numberSize = p.numberSize ?? 'long';
  if (p.caption && p.caption !== p.name) f.caption = p.caption;
  if (p.description) f.description = p.description;
  if (p.required) f.required = true;
  if (p.defaultValue !== undefined) f.defaultValue = p.defaultValue;
  if (p.validationRule) { f.validationRule = p.validationRule; if (p.validationText) f.validationText = p.validationText; }
  if (p.format) f.format = p.format;
  return f;
}

/** The TableDef of a proposed table: only the checked fields, the primary key, and an index on each foreign key field. */
export function tableDefOf(t: ProposedTable, rels: ProposedRelationship[]): TableDef {
  const fields = t.fields.filter(f => f.include || t.primaryKey.some(k => lc(k) === lc(f.name))).map(fieldDefOf);
  const pk = t.primaryKey.filter(k => fields.some(f => lc(f.name) === lc(k)));
  const indexes: IndexDef[] = [];
  if (pk.length) indexes.push({ name: 'PrimaryKey', primary: true, fields: pk.map(name => ({ name })) });
  for (const r of rels) {
    if (lc(r.foreignTable) !== lc(t.name) || !fields.some(f => lc(f.name) === lc(r.foreignField))) continue;
    if (pk.length === 1 && lc(pk[0]!) === lc(r.foreignField)) continue;
    if (indexes.some(i => lc(i.name) === lc(r.foreignField))) continue;
    indexes.push({ name: r.foreignField, fields: [{ name: r.foreignField }] });
  }
  return { name: t.name, ...(t.description ? { description: t.description } : {}), fields, indexes };
}

function cell(f: FieldDef, v: string | number | boolean | null): DbValue {
  if (v === null || v === undefined || v === '') return null;
  switch (f.type) {
    case 'number': case 'currency': case 'autonumber': { const n = Number(v); return Number.isFinite(n) ? n : null; }
    case 'yesno': return v === true || v === 1 || /^(true|yes|1|-1)$/i.test(String(v)) ? 1 : 0;
    case 'datetime': return String(v).slice(0, 19).replace('T', ' ').replace(/ 00:00:00$/, '');
    default: return String(v).slice(0, f.type === 'text' ? f.size ?? 255 : 65535);
  }
}

/** Parent tables first, so enforced relationships hold while sample rows go in. */
function insertOrder(tables: string[], rels: Relationship[]): string[] {
  const left = [...tables], out: string[] = [];
  while (left.length) {
    const next = left.find(t => !rels.some(r => lc(r.foreignTable) === lc(t) && lc(r.table) !== lc(t) && left.some(l => lc(l) === lc(r.table))));
    const pick = next ?? left[0]!;
    out.push(pick);
    left.splice(left.indexOf(pick), 1);
  }
  return out;
}

export async function buildFromProposal(vdb: VdbFile, proposal: Proposal): Promise<BuildReport> {
  const schema = new SchemaStore(vdb);
  const relStore = new RelationshipStore(vdb, schema);
  const queries = new QueryStore(vdb, schema);
  const report: BuildReport = { tables: [], relationships: 0, rows: 0, queries: [], messages: [] };
  const msg = (m: string) => report.messages.push(m);
  const wanted = proposal.tables.filter(t => t.include);
  const wantedRels = proposal.relationships.filter(r => r.include);

  const defs = new Map<string, TableDef>();
  for (const t of wanted) {
    let def = tableDefOf(t, wantedRels);
    try {
      await schema.create(def);
    } catch (e) {
      // a rule or default the engine cannot take: build the table without them
      const plain: TableDef = { ...def, fields: def.fields.map(f => ({ ...f, validationRule: undefined, validationText: undefined, defaultValue: f.type === 'text' ? undefined : f.defaultValue, format: undefined })) };
      try {
        await schema.create(plain);
        msg(`Table '${t.name}': its rules, formats or defaults were left out (${parseDbError(e).message}).`);
        def = plain;
      } catch (e2) {
        msg(`Table '${t.name}' was skipped: ${parseDbError(e2).message}`);
        continue;
      }
    }
    defs.set(lc(t.name), def);
    report.tables.push(t.name);
  }

  const saved: Relationship[] = [];
  for (const r of wantedRels) {
    const label = `${r.table} -> ${r.foreignTable}`;
    if (!defs.has(lc(r.table)) || !defs.has(lc(r.foreignTable))) { msg(`Relationship ${label} was skipped: a table is missing.`); continue; }
    if (!defs.get(lc(r.table))!.fields.some(f => lc(f.name) === lc(r.field)) || !defs.get(lc(r.foreignTable))!.fields.some(f => lc(f.name) === lc(r.foreignField))) {
      msg(`Relationship ${label} was skipped: a field is missing.`); continue;
    }
    const rel: Relationship = {
      name: await relStore.suggestName(r.table, r.foreignTable), table: r.table, foreignTable: r.foreignTable,
      fields: [{ field: r.field, foreignField: r.foreignField }], enforce: r.enforce, cascadeUpdate: r.cascadeUpdate, cascadeDelete: r.cascadeDelete, joinType: 1,
    };
    try {
      const problems = await relStore.problems(rel);
      if (problems.length) { msg(`Relationship ${label} was skipped: ${problems[0]}`); continue; }
      await relStore.save(rel);
      saved.push(rel);
      report.relationships++;
    } catch (e) {
      msg(`Relationship ${label} was skipped: ${parseDbError(e).message}`);
    }
  }
  if (saved.length) {
    // the Relationships window: a row of lists, wrapped
    await relStore.saveLayout({
      tables: report.tables.map((name, i) => {
        const n = defs.get(lc(name))!.fields.length;
        return { name, x: 20 + (i % 4) * 220, y: 20 + Math.floor(i / 4) * 190, width: 160, height: 20 + (n + 1) * 15 + 2 };
      }),
    }).catch(() => undefined);
  }

  for (const t of insertOrder(report.tables, saved)) {
    const def = defs.get(lc(t))!;
    for (const s of proposal.samples.filter(x => x.include && lc(x.table) === lc(t))) {
      let failed = 0;
      for (const row of s.rows) {
        const cols = Object.keys(row).filter(k => def.fields.some(f => lc(f.name) === lc(k)));
        if (!cols.length) continue;
        const vals = cols.map(c => cell(def.fields.find(f => lc(f.name) === lc(c))!, row[c]!));
        try {
          await vdb.execute(`INSERT INTO [${t}] (${cols.map(c => `[${c}]`).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, vals);
          report.rows++;
        } catch { failed++; }
      }
      if (failed) msg(`${failed} sample row${failed === 1 ? '' : 's'} of '${t}' could not be added (they break a rule or a relationship).`);
    }
  }

  for (const q of proposal.queries.filter(x => x.include)) {
    let kind = '';
    try { kind = queries.typeOf(q.sql); } catch { /* check below reports it */ }
    if (kind && !QUERY_KINDS.has(kind)) { msg(`Saved query '${q.name}' was skipped: only select queries are saved from a proposal.`); continue; }
    const problem = await queries.check(q.sql);
    if (problem) { msg(`Saved query '${q.name}' was skipped: ${problem}`); continue; }
    try {
      await queries.save({ name: q.name, sql: q.sql });
      report.queries.push(q.name);
    } catch (e) {
      msg(`Saved query '${q.name}' was skipped: ${parseDbError(e).message}`);
    }
  }
  return report;
}
