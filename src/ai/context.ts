// The open database as text for a prompt: tables with fields and types, relationships, saved query names.

import type { RelationshipStore } from '../schema/relationships';
import type { SchemaStore } from '../schema/schemaStore';
import type { QueryStore } from '../query/queryStore';
import { DATA_TYPE_LABEL, NUMBER_SIZE_LABEL, primaryKey, type FieldDef } from '../schema/types';

const MAX_TABLES = 60;
const MAX_FIELDS = 80;

const bracket = (n: string) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(n) ? n : `[${n}]`);

function describeField(f: FieldDef, pk: Set<string>): string {
  const type = f.type === 'text' ? `Text(${f.size ?? 50})` : f.type === 'number' ? `Number(${NUMBER_SIZE_LABEL[f.numberSize ?? 'long']})` : DATA_TYPE_LABEL[f.type];
  const flags = [pk.has(f.name.toLowerCase()) ? 'key' : '', f.required ? 'required' : ''].filter(Boolean);
  return `${bracket(f.name)} ${type}${flags.length ? ` ${flags.join(' ')}` : ''}`;
}

/** The "Database" section of a prompt (no data, only structure). Empty database: says so. */
export async function describeDatabase(schema: SchemaStore, rels: RelationshipStore, queries: QueryStore): Promise<string> {
  const lines: string[] = ['Database:'];
  const names = (await schema.tableNames()).slice(0, MAX_TABLES);
  if (!names.length) lines.push('(no tables yet)');
  for (const n of names) {
    const t = await schema.get(n);
    if (!t) continue;
    const pk = new Set((primaryKey(t)?.fields ?? []).map(f => f.name.toLowerCase()));
    const fields = t.fields.slice(0, MAX_FIELDS).map(f => describeField(f, pk));
    lines.push(`Table ${bracket(t.name)}${t.description ? ` (${t.description})` : ''}: ${fields.join(', ')}${t.fields.length > MAX_FIELDS ? ', ...' : ''}`);
  }
  const rl = await rels.list();
  if (rl.length) {
    lines.push('Relationships (one-to-many):');
    for (const r of rl) lines.push(`${bracket(r.table)}.${r.fields.map(f => bracket(f.field)).join(',')} -> ${bracket(r.foreignTable)}.${r.fields.map(f => bracket(f.foreignField)).join(',')}`);
  }
  const qn = await queries.names();
  if (qn.length) lines.push(`Saved queries (can be used like tables): ${qn.map(bracket).join(', ')}`);
  return lines.join('\n');
}
