// The schema proposal the "describe your database" wizard asks the model for: its JSON shape, and a strict hand-written
// validator that repairs what it can and reports (never silently drops) what it cannot.

import { validObjectName } from '../db/vdbFile';
import { validName } from '../schema/ddl';
import { DATA_TYPES, NUMBER_SIZES, TEXT_SIZE_DEFAULT, TEXT_SIZE_MAX, type DataType, type NumberSize } from '../schema/types';

export interface ProposedField {
  name: string;
  type: DataType;
  size?: number;
  numberSize?: NumberSize;
  caption?: string;
  description?: string;
  required?: boolean;
  defaultValue?: string;
  validationRule?: string;
  validationText?: string;
  format?: string;
  /** The review dialog's checkbox. */
  include: boolean;
}

export interface ProposedTable {
  name: string;
  description?: string;
  fields: ProposedField[];
  /** Field names of the primary key (never empty after validation). */
  primaryKey: string[];
  include: boolean;
}

export interface ProposedRelationship {
  /** The "one" side. */
  table: string;
  field: string;
  /** The "many" side. */
  foreignTable: string;
  foreignField: string;
  enforce: boolean;
  cascadeUpdate: boolean;
  cascadeDelete: boolean;
  include: boolean;
}

export interface ProposedQuery { name: string; sql: string; include: boolean }

export interface ProposedRows { table: string; rows: Record<string, string | number | boolean | null>[]; include: boolean }

export interface Proposal {
  tables: ProposedTable[];
  relationships: ProposedRelationship[];
  queries: ProposedQuery[];
  samples: ProposedRows[];
}

export interface ParsedProposal {
  proposal: Proposal | null;
  /** What was repaired or skipped, one sentence each; when `proposal` is null, why the answer was unusable. */
  problems: string[];
}

export const LIMITS = { tables: 30, fields: 60, relationships: 60, queries: 20, rows: 100 };

const TYPE_ALIASES: Record<string, DataType> = {
  string: 'text', varchar: 'text', char: 'text', integer: 'number', int: 'number', long: 'number', double: 'number', float: 'number', decimal: 'number',
  single: 'number', byte: 'number', date: 'datetime', 'date/time': 'datetime', time: 'datetime', timestamp: 'datetime',
  money: 'currency', bool: 'yesno', boolean: 'yesno', 'yes/no': 'yesno', id: 'autonumber', counter: 'autonumber',
  url: 'hyperlink', link: 'hyperlink', note: 'memo', notes: 'memo', longtext: 'memo', blob: 'ole', object: 'ole',
};
const SIZE_ALIASES: Record<string, NumberSize> = { 'long integer': 'long', longinteger: 'long', int: 'integer', short: 'integer', real: 'single', float: 'double' };

const lc = (s: string) => s.toLowerCase();
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : undefined);
const bool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : v === 'true' || v === 1 ? true : v === 'false' || v === 0 ? false : d);

/** The JSON object in the model's answer: a ```json fence, or from the first "{" to the last "}". Null when there is none. */
export function extractJson(text: string): string | null {
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const body = fence && fence[1]!.includes('{') ? fence[1]! : text;
  const a = body.indexOf('{'), b = body.lastIndexOf('}');
  return a >= 0 && b > a ? body.slice(a, b + 1) : null;
}

/** A name made valid: forbidden characters become "_" and it is cut to 64 characters. */
export function cleanName(name: string): string {
  // eslint-disable-next-line no-control-regex
  return name.replace(/[.!`[\]\x00-\x1f]/g, '_').trim().slice(0, 64);
}

function fieldOf(raw: unknown, where: string, problems: string[]): ProposedField | null {
  if (!isObj(raw)) { problems.push(`${where}: a field that is not an object was skipped.`); return null; }
  const rawName = str(raw.name);
  if (!rawName) { problems.push(`${where}: a field without a name was skipped.`); return null; }
  const name = cleanName(rawName);
  if (name !== rawName) problems.push(`${where}: field '${rawName}' was renamed '${name}'.`);
  if (!validName(name)) { problems.push(`${where}: field '${rawName}' has no valid name and was skipped.`); return null; }
  const rawType = (str(raw.type) ?? 'text').toLowerCase();
  let type = (DATA_TYPES as readonly string[]).includes(rawType) ? rawType as DataType : TYPE_ALIASES[rawType];
  if (!type) { problems.push(`${where}.${name}: unknown type '${str(raw.type)}', using Text.`); type = 'text'; }
  const f: ProposedField = { name, type, include: true };
  if (type === 'text') {
    let size = typeof raw.size === 'number' ? Math.round(raw.size) : typeof raw.size === 'string' ? Number(raw.size) : TEXT_SIZE_DEFAULT;
    if (!Number.isFinite(size) || size < 1) size = TEXT_SIZE_DEFAULT;
    if (size > TEXT_SIZE_MAX) { problems.push(`${where}.${name}: size ${size} is above ${TEXT_SIZE_MAX}; changed to ${TEXT_SIZE_MAX}.`); size = TEXT_SIZE_MAX; }
    f.size = size;
  }
  if (type === 'number') {
    const rs = (str(raw.numberSize) ?? rawType).toLowerCase();
    const ns = (NUMBER_SIZES as readonly string[]).includes(rs) ? rs as NumberSize : SIZE_ALIASES[rs];
    f.numberSize = ns && ns !== 'decimal' ? ns : 'long';
  }
  const caption = str(raw.caption); if (caption) f.caption = caption.slice(0, 255);
  const description = str(raw.description); if (description) f.description = description.slice(0, 255);
  if (bool(raw.required, false) && type !== 'autonumber') f.required = true;
  if (raw.defaultValue !== undefined && type !== 'autonumber') {
    const d = str(raw.defaultValue) ?? (typeof raw.defaultValue === 'boolean' ? String(raw.defaultValue) : undefined);
    if (d) f.defaultValue = d;
  }
  const vr = str(raw.validationRule); if (vr) f.validationRule = vr;
  const vt = str(raw.validationText); if (vt) f.validationText = vt.slice(0, 255);
  const fmt = str(raw.format); if (fmt) f.format = fmt;
  return f;
}

/** Validates the model's answer (text with JSON in it). Repairs what can be repaired and lists every change in `problems`. */
export function parseProposal(answer: string): ParsedProposal {
  const problems: string[] = [];
  const json = extractJson(answer);
  if (!json) return { proposal: null, problems: ['The answer contains no JSON object.'] };
  let raw: unknown;
  try { raw = JSON.parse(json); } catch (e) { return { proposal: null, problems: [`The answer is not valid JSON (${e instanceof Error ? e.message : String(e)}).`] }; }
  if (!isObj(raw) || !Array.isArray(raw.tables)) return { proposal: null, problems: ['The JSON has no "tables" list.'] };

  const tables: ProposedTable[] = [];
  const seen = new Set<string>();
  for (const [i, rt] of raw.tables.entries()) {
    if (tables.length >= LIMITS.tables) { problems.push(`Only the first ${LIMITS.tables} tables are used.`); break; }
    if (!isObj(rt)) { problems.push(`Table ${i + 1} is not an object and was skipped.`); continue; }
    const rawName = str(rt.name);
    if (!rawName) { problems.push(`Table ${i + 1} has no name and was skipped.`); continue; }
    const name = cleanName(rawName);
    if (name !== rawName) problems.push(`Table '${rawName}' was renamed '${name}'.`);
    if (!validName(name) || !validObjectName(name) || /^(vdb_|sqlite_)/i.test(name)) { problems.push(`Table '${rawName}' has no valid name and was skipped.`); continue; }
    if (seen.has(lc(name))) { problems.push(`Table '${name}' appears twice; the second one was skipped.`); continue; }
    if (!Array.isArray(rt.fields)) { problems.push(`Table '${name}' has no field list and was skipped.`); continue; }
    const fields: ProposedField[] = [];
    const fnames = new Set<string>();
    for (const rf of rt.fields.slice(0, LIMITS.fields)) {
      const f = fieldOf(rf, name, problems);
      if (!f) continue;
      if (fnames.has(lc(f.name))) { problems.push(`${name}: field '${f.name}' appears twice; the second one was skipped.`); continue; }
      fnames.add(lc(f.name));
      fields.push(f);
    }
    if (rt.fields.length > LIMITS.fields) problems.push(`${name}: only the first ${LIMITS.fields} fields are used.`);
    if (!fields.length) { problems.push(`Table '${name}' has no usable fields and was skipped.`); continue; }
    let firstAuto = true;
    for (const f of fields) {
      if (f.type !== 'autonumber') continue;
      if (firstAuto) { firstAuto = false; continue; }
      f.type = 'number'; f.numberSize = 'long';
      problems.push(`${name}: only one AutoNumber field is allowed; '${f.name}' is now a Number.`);
    }
    // the primary key: the listed fields that exist, else the AutoNumber field, else a new AutoNumber "ID"
    const listed = Array.isArray(rt.primaryKey) ? rt.primaryKey : typeof rt.primaryKey === 'string' ? [rt.primaryKey] : [];
    let primaryKey = listed.map(str).filter((n): n is string => !!n).map(n => fields.find(f => lc(f.name) === lc(n))?.name).filter((n): n is string => !!n);
    if (listed.length && primaryKey.length < listed.length) problems.push(`${name}: part of the primary key names fields that do not exist and was dropped.`);
    primaryKey = [...new Set(primaryKey)];
    if (!primaryKey.length) {
      const auto = fields.find(f => f.type === 'autonumber');
      if (auto) primaryKey = [auto.name];
      else {
        let id = 'ID';
        for (let n = 2; fnames.has(lc(id)); n++) id = `ID${n}`;
        fields.unshift({ name: id, type: 'autonumber', include: true, caption: 'ID' });
        primaryKey = [id];
        problems.push(`${name}: no primary key was given; an AutoNumber field '${id}' was added.`);
      }
    }
    seen.add(lc(name));
    const description = str(rt.description);
    tables.push({ name, ...(description ? { description: description.slice(0, 255) } : {}), fields, primaryKey, include: true });
  }
  if (!tables.length) return { proposal: null, problems: [...problems, 'No usable table was found.'] };

  const find = (t: string) => tables.find(x => lc(x.name) === lc(t));
  const relationships: ProposedRelationship[] = [];
  const rels = Array.isArray(raw.relationships) ? raw.relationships : [];
  for (const rr of rels.slice(0, LIMITS.relationships)) {
    if (!isObj(rr)) { problems.push('A relationship that is not an object was skipped.'); continue; }
    const t1 = find(str(rr.table) ?? str(rr.primaryTable) ?? ''), t2 = find(str(rr.foreignTable) ?? str(rr.relatedTable) ?? '');
    const label = `${str(rr.table) ?? '?'} -> ${str(rr.foreignTable) ?? '?'}`;
    if (!t1 || !t2) { problems.push(`Relationship ${label} names a table that does not exist and was skipped.`); continue; }
    const f1n = str(rr.field) ?? str(rr.primaryField) ?? t1.primaryKey[0]!;
    const f1 = t1.fields.find(f => lc(f.name) === lc(f1n));
    const f2n = str(rr.foreignField) ?? str(rr.relatedField) ?? f1n;
    const f2 = t2.fields.find(f => lc(f.name) === lc(f2n));
    if (!f1 || !f2) { problems.push(`Relationship ${label} names a field that does not exist and was skipped.`); continue; }
    // the "one" side must be unique: exactly its primary key
    if (!(t1.primaryKey.length === 1 && lc(t1.primaryKey[0]!) === lc(f1.name))) { problems.push(`Relationship ${label}: ${t1.name}.${f1.name} is not the primary key and was skipped.`); continue; }
    if (f2.type === 'autonumber' && !(t1 === t2)) {
      // an AutoNumber cannot hold a foreign key; it holds the key's number instead
      f2.type = 'number'; f2.numberSize = 'long'; delete f2.size;
      problems.push(`${t2.name}.${f2.name} holds the key of ${t1.name}, so it is now a Number (Long Integer).`);
    } else if (f2.type === 'autonumber') { problems.push(`Relationship ${label}: the related field is an AutoNumber and was skipped.`); continue; }
    if (f1.type === 'autonumber' && f2.type !== 'number') {
      f2.type = 'number'; f2.numberSize = 'long'; delete f2.size;
      problems.push(`${t2.name}.${f2.name}: changed to a Number (Long Integer) to match ${t1.name}.${f1.name}.`);
    }
    if (relationships.some(r => lc(r.table) === lc(t1.name) && lc(r.foreignTable) === lc(t2.name) && lc(r.foreignField) === lc(f2.name))) continue;
    const enforce = bool(rr.enforce, true);
    relationships.push({
      table: t1.name, field: f1.name, foreignTable: t2.name, foreignField: f2.name, enforce,
      cascadeUpdate: enforce && bool(rr.cascadeUpdate, true), cascadeDelete: enforce && bool(rr.cascadeDelete, false), include: true,
    });
  }

  const queries: ProposedQuery[] = [];
  const qnames = new Set<string>();
  for (const rq of (Array.isArray(raw.queries) ? raw.queries : []).slice(0, LIMITS.queries)) {
    const name = isObj(rq) ? str(rq.name) : undefined, sql = isObj(rq) ? str(rq.sql) : undefined;
    if (!name || !sql) { problems.push('A saved query without a name or SQL was skipped.'); continue; }
    const clean = cleanName(name);
    if (!validObjectName(clean) || qnames.has(lc(clean)) || find(clean)) { problems.push(`Saved query '${name}' has a name that is invalid or already used and was skipped.`); continue; }
    qnames.add(lc(clean));
    queries.push({ name: clean, sql, include: true });
  }

  const samples: ProposedRows[] = [];
  const rawSamples = raw.sampleRows ?? raw.samples;
  const entries: [string, unknown][] = isObj(rawSamples) ? Object.entries(rawSamples)
    : Array.isArray(rawSamples) ? rawSamples.filter(isObj).map(s => [str(s.table) ?? '', s.rows] as [string, unknown]) : [];
  for (const [tn, rows] of entries) {
    const t = find(tn);
    if (!t) { problems.push(`Sample rows for '${tn}' were skipped: there is no such table.`); continue; }
    if (!Array.isArray(rows)) continue;
    const good: ProposedRows['rows'] = [];
    for (const r of rows.slice(0, LIMITS.rows)) {
      if (!isObj(r)) continue;
      const row: ProposedRows['rows'][number] = {};
      for (const [k, v] of Object.entries(r)) {
        const f = t.fields.find(x => lc(x.name) === lc(k));
        if (!f || (v !== null && typeof v === 'object')) continue;
        row[f.name] = v as string | number | boolean | null;
      }
      if (Object.keys(row).length) good.push(row);
    }
    if (good.length) samples.push({ table: t.name, rows: good, include: true });
  }
  return { proposal: { tables, relationships, queries, samples }, problems };
}

/** Keeps the rest of a proposal pointing at the right name after the review dialog renamed a table. */
export function renameTable(p: Proposal, from: string, to: string): void {
  for (const r of p.relationships) { if (lc(r.table) === lc(from)) r.table = to; if (lc(r.foreignTable) === lc(from)) r.foreignTable = to; }
  for (const s of p.samples) if (lc(s.table) === lc(from)) s.table = to;
}

/** Same for a renamed field (primary key, relationships, sample rows). */
export function renameField(p: Proposal, table: string, from: string, to: string): void {
  const t = p.tables.find(x => lc(x.name) === lc(table));
  if (t) t.primaryKey = t.primaryKey.map(k => (lc(k) === lc(from) ? to : k));
  for (const r of p.relationships) {
    if (lc(r.table) === lc(table) && lc(r.field) === lc(from)) r.field = to;
    if (lc(r.foreignTable) === lc(table) && lc(r.foreignField) === lc(from)) r.foreignField = to;
  }
  for (const s of p.samples) if (lc(s.table) === lc(table)) for (const row of s.rows) if (from in row) { row[to] = row[from]!; delete row[from]; }
}
