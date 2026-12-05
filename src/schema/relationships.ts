// Relationships (see relationshipTypes.ts): enforced ones are SQLite foreign keys on the related table, written by
// rebuilding that table; vdb_meta keeps every relationship's name and join type, and the unenforced ones entirely.
// SQLite's foreign keys are the truth for enforced relationships: one that SQL added shows up with a made-up name, one
// that SQL removed disappears.

import { isUserTable, type SqlRunner, type VdbFile } from '../db/vdbFile';
import { validName } from './ddl';
import type { ForeignKey, SchemaStore } from './schemaStore';
import { primaryKey, type FieldDef, type TableDef } from './types';
import type { Relationship, RelationshipApi, RelationshipKind, RelationshipLayout } from './relationshipTypes';

const META_KEY = 'relationships';
const LAYOUT_KEY = 'relationships.layout';
const lc = (s: string) => s.toLowerCase();
const fail = (n: number, msg: string): Error => new Error(`${n}|${msg}`);

async function readJson<T>(run: SqlRunner, key: string, fallback: T): Promise<T> {
  const r = await run.query('SELECT value FROM vdb_meta WHERE key = ?', [key]);
  if (!r.rows.length) return fallback;
  try {
    return JSON.parse(String(r.rows[0][0])) as T;
  } catch {
    return fallback;
  }
}

async function writeJson(run: SqlRunner, key: string, value: unknown): Promise<void> {
  await run.execute('INSERT INTO vdb_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [key, JSON.stringify(value)]);
}

/** The stored relationships (all of them, as last saved; enforced ones may be stale, see RelationshipStore.list). */
export const readRelationshipMeta = (run: SqlRunner): Promise<Relationship[]> => readJson<Relationship[]>(run, META_KEY, []);
export const writeRelationshipMeta = (run: SqlRunner, rels: Relationship[]): Promise<void> => writeJson(run, META_KEY, rels);

/** The stored relationships after table `from` was renamed to `to` (SQLite updates the foreign keys itself). */
export async function renameTableInRelationships(run: SqlRunner, from: string, to: string): Promise<void> {
  const rels = await readRelationshipMeta(run);
  if (!rels.some(r => lc(r.table) === lc(from) || lc(r.foreignTable) === lc(from))) return;
  for (const r of rels) {
    if (lc(r.table) === lc(from)) r.table = to;
    if (lc(r.foreignTable) === lc(from)) r.foreignTable = to;
  }
  await writeRelationshipMeta(run, rels);
  const layout = await readJson<RelationshipLayout>(run, LAYOUT_KEY, { tables: [] });
  for (const t of layout.tables) {
    if (t.table !== undefined) { if (lc(t.table) === lc(from)) t.table = to; }
    else if (lc(t.name) === lc(from)) t.name = to;
  }
  await writeJson(run, LAYOUT_KEY, layout);
}

/** The stored relationships after fields of `table` were renamed (`renames`: lower-case old name -> new name). */
export async function renameFieldsInRelationships(run: SqlRunner, table: string, renames: Map<string, string>): Promise<void> {
  if (!renames.size) return;
  const rels = await readRelationshipMeta(run);
  let changed = false;
  for (const r of rels) {
    for (const p of r.fields) {
      if (lc(r.table) === lc(table) && renames.has(lc(p.field))) { p.field = renames.get(lc(p.field))!; changed = true; }
      if (lc(r.foreignTable) === lc(table) && renames.has(lc(p.foreignField))) { p.foreignField = renames.get(lc(p.foreignField))!; changed = true; }
    }
  }
  if (changed) await writeRelationshipMeta(run, rels);
}

/** Stored relationships that use `table` (and, when given, one of `fields`: lower-case names). */
export async function relationshipsUsing(run: SqlRunner, table: string, fields?: Set<string>): Promise<Relationship[]> {
  return (await readRelationshipMeta(run)).filter(r => {
    const asPrimary = lc(r.table) === lc(table) && (!fields || r.fields.some(p => fields.has(lc(p.field))));
    const asRelated = lc(r.foreignTable) === lc(table) && (!fields || r.fields.some(p => fields.has(lc(p.foreignField))));
    return asPrimary || asRelated;
  });
}

const sameFields = (a: Relationship, b: Relationship) => a.fields.length === b.fields.length &&
  a.fields.every(p => b.fields.some(x => lc(x.field) === lc(p.field) && lc(x.foreignField) === lc(p.foreignField)));
const sameLink = (a: Relationship, b: Relationship) => lc(a.table) === lc(b.table) && lc(a.foreignTable) === lc(b.foreignTable) && sameFields(a, b);

/** True when `fields` (any order) are exactly the primary key or a unique index of `t`. */
function isUnique(t: TableDef, fields: string[]): boolean {
  const want = new Set(fields.map(lc));
  return t.indexes.some(ix => (ix.primary || ix.unique) && ix.fields.length === want.size && ix.fields.every(f => want.has(lc(f.name))));
}

/** Field types that can be related (an AutoNumber matches a Long Integer; Text sizes may differ). */
function compatible(a: FieldDef, b: FieldDef): boolean {
  const norm = (f: FieldDef) => (f.type === 'autonumber' ? 'number:long' : f.type === 'number' ? `number:${f.numberSize ?? 'long'}` : f.type === 'memo' || f.type === 'hyperlink' ? 'text' : f.type);
  return norm(a) === norm(b);
}

export class RelationshipStore implements RelationshipApi {
  constructor(private readonly db: VdbFile, private readonly schema: SchemaStore) {}

  async list(): Promise<Relationship[]> {
    return this.listWith(this.db);
  }

  private async listWith(run: SqlRunner): Promise<Relationship[]> {
    const meta = await readRelationshipMeta(run);
    const t = await run.query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name");
    const tables = t.rows.map(r => String(r[0])).filter(isUserTable);
    const real = new Map(tables.map(t => [lc(t), t]));
    const out: Relationship[] = [];
    const taken = new Set<string>();
    for (const child of tables) {
      for (const fk of await this.schema.foreignKeysWith(run, child)) {
        const parent = real.get(lc(fk.parent));
        if (!parent) continue;
        const to = fk.to.some(c => c === null) ? primaryKey((await this.schema.getWith(run, parent))!)?.fields.map(f => f.name) ?? [] : fk.to as string[];
        if (to.length !== fk.from.length) continue;
        const r: Relationship = {
          name: '', table: parent, foreignTable: child, fields: fk.from.map((f, i) => ({ field: to[i], foreignField: f })),
          enforce: true, cascadeUpdate: fk.onUpdate.toUpperCase() === 'CASCADE', cascadeDelete: fk.onDelete.toUpperCase() === 'CASCADE', joinType: 1,
        };
        const m = meta.find(x => x.enforce && sameLink(x, r));
        if (m) { r.name = m.name; r.joinType = m.joinType; }
        out.push(r);
      }
    }
    for (const m of meta) if (!m.enforce && real.has(lc(m.table)) && real.has(lc(m.foreignTable))) out.push({ ...m, table: real.get(lc(m.table))!, foreignTable: real.get(lc(m.foreignTable))! });
    for (const r of out) if (r.name) taken.add(lc(r.name));
    for (const r of out) {
      if (r.name) continue;
      r.name = uniqueName(`${r.table}${r.foreignTable}`, taken);
      taken.add(lc(r.name));
    }
    return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }

  async suggestName(table: string, foreignTable: string): Promise<string> {
    return uniqueName(`${table}${foreignTable}`, new Set((await this.list()).map(r => lc(r.name))));
  }

  async kind(r: Relationship): Promise<RelationshipKind> {
    const [t, f] = await Promise.all([this.schema.get(r.table), this.schema.get(r.foreignTable)]);
    if (!t || !f || !r.fields.length) return 'indeterminate';
    const one = isUnique(t, r.fields.map(p => p.field));
    if (!one) return 'indeterminate';
    return isUnique(f, r.fields.map(p => p.foreignField)) ? 'one-to-one' : 'one-to-many';
  }

  async problems(r: Relationship, originalName?: string): Promise<string[]> {
    return this.problemsWith(this.db, r, originalName);
  }

  private async problemsWith(run: SqlRunner, r: Relationship, originalName?: string): Promise<string[]> {
    const out: string[] = [];
    if (!validName(r.name)) out.push(`'${r.name}' is not a valid relationship name.`);
    const t = await this.schema.getWith(run, r.table), f = await this.schema.getWith(run, r.foreignTable);
    if (!t) out.push(`The table '${r.table}' does not exist.`);
    if (!f) out.push(`The table '${r.foreignTable}' does not exist.`);
    if (!t || !f) return out;
    if (!r.fields.length) out.push('Choose at least one pair of fields to relate.');
    for (const p of r.fields) {
      const a = t.fields.find(x => lc(x.name) === lc(p.field)), b = f.fields.find(x => lc(x.name) === lc(p.foreignField));
      if (!a) out.push(`The table '${t.name}' has no field '${p.field}'.`);
      if (!b) out.push(`The table '${f.name}' has no field '${p.foreignField}'.`);
      if (a && b && !compatible(a, b)) out.push(`'${t.name}.${a.name}' and '${f.name}.${b.name}' have different data types. Related fields must have the same data type (an AutoNumber matches a Long Integer number).`);
    }
    if (new Set(r.fields.map(p => `${lc(p.field)}\u0000${lc(p.foreignField)}`)).size !== r.fields.length) out.push('A pair of fields is listed twice.');
    if (out.length) return out;
    const others = (await this.listWith(run)).filter(x => !originalName || lc(x.name) !== lc(originalName));
    if (others.some(x => lc(x.name) === lc(r.name))) out.push(`A relationship named '${r.name}' already exists.`);
    if (others.some(x => sameLink(x, r))) out.push(`A relationship between these fields of '${t.name}' and '${f.name}' already exists.`);
    if (r.enforce) {
      if (!isUnique(t, r.fields.map(p => p.field))) {
        out.push(`No unique index found for the referenced field(s) of the primary table '${t.name}'. Make them its primary key, or give them a unique index, to enforce referential integrity.`);
        return out;
      }
      const n = await this.orphans(run, r);
      if (n) out.push(`Data in the table '${f.name}' violates referential integrity rules: ${n} record${n === 1 ? ' has' : 's have'} no related record in '${t.name}'.`);
    }
    return out;
  }

  /** Records of the related table whose (non-null) fields match no record of the primary table. */
  private async orphans(run: SqlRunner, r: Relationship): Promise<number> {
    const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
    const notNull = r.fields.map(p => `c.${q(p.foreignField)} IS NOT NULL`).join(' AND ');
    const match = r.fields.map(p => `p.${q(p.field)} = c.${q(p.foreignField)}`).join(' AND ');
    const res = await run.query(`SELECT COUNT(*) FROM ${q(r.foreignTable)} AS c WHERE ${notNull} AND NOT EXISTS (SELECT 1 FROM ${q(r.table)} AS p WHERE ${match})`);
    return Number(res.rows[0][0]);
  }

  async save(r: Relationship, originalName?: string): Promise<void> {
    await this.db.transaction(async tx => {
      const problems = await this.problemsWith(tx, r, originalName);
      if (problems.length) throw fail(3368, problems.join('\n'));
      const all = await this.listWith(tx);
      const old = originalName ? all.find(x => lc(x.name) === lc(originalName)) : undefined;
      if (originalName && !old) throw fail(3270, `The relationship '${originalName}' does not exist.`);
      if (old?.enforce) await this.setKey(tx, old, null);
      if (r.enforce) await this.setKey(tx, r, r);
      const kept = all.filter(x => x !== old);
      await writeRelationshipMeta(tx, [...kept, { ...r, fields: r.fields.map(p => ({ ...p })) }]);
    }, { foreignKeysOff: true });
  }

  async remove(name: string): Promise<void> {
    await this.db.transaction(async tx => {
      const all = await this.listWith(tx);
      const old = all.find(x => lc(x.name) === lc(name));
      if (!old) throw fail(3270, `The relationship '${name}' does not exist.`);
      if (old.enforce) await this.setKey(tx, old, null);
      await writeRelationshipMeta(tx, all.filter(x => x !== old));
    }, { foreignKeysOff: true });
  }

  /** Rebuilds `link`'s related table with its foreign key for `link`'s fields replaced by `next`'s (or removed). */
  private async setKey(tx: SqlRunner, link: Relationship, next: Relationship | null): Promise<void> {
    const fks = await this.schema.foreignKeysWith(tx, link.foreignTable);
    const parentPk = primaryKey((await this.schema.getWith(tx, link.table))!)?.fields.map(f => f.name) ?? [];
    const matches = (fk: ForeignKey) => {
      if (lc(fk.parent) !== lc(link.table) || fk.from.length !== link.fields.length) return false;
      const to = fk.to.some(c => c === null) ? parentPk : fk.to as string[];
      return fk.from.every((c, i) => link.fields.some(p => lc(p.foreignField) === lc(c) && lc(p.field) === lc(to[i] ?? '')));
    };
    const rest = fks.filter(fk => !matches(fk));
    if (next) {
      const action = (on: boolean) => (on ? 'CASCADE' : 'NO ACTION');
      rest.push({
        parent: next.table, from: next.fields.map(p => p.foreignField), to: next.fields.map(p => p.field),
        onUpdate: action(next.cascadeUpdate), onDelete: action(next.cascadeDelete),
      });
    }
    await this.schema.rebuildWithKeys(tx, link.foreignTable, rest);
  }

  async layout(): Promise<RelationshipLayout> {
    return readJson<RelationshipLayout>(this.db, LAYOUT_KEY, { tables: [] });
  }

  async saveLayout(l: RelationshipLayout): Promise<void> {
    await writeJson(this.db, LAYOUT_KEY, l);
  }
}

function uniqueName(base: string, taken: Set<string>): string {
  const b = base.slice(0, 60);
  if (!taken.has(lc(b))) return b;
  for (let i = 1; ; i++) if (!taken.has(lc(`${b}${i}`))) return `${b}${i}`;
}
