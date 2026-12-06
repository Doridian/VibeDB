// The editing state of a Table Design session, without any DOM: the fields in order, the table's indexes and properties.
// It keeps the rules the designer promises: a renamed field keeps its data (every loaded field carries `sourceName`),
// indexes follow renames and deletions, and the Indexed property is a view onto the single-field indexes.

import { ruleProblem } from '../schema/fieldValues';
import { validateTableDef } from '../schema/ddl';
import {
  fieldIndexed, newField, normalizeField, primaryKey, type DataType, type FieldDef, type IndexDef, type TableDef,
} from '../schema/types';
import { formatsFor } from './fieldProps';

export type Indexed = 'no' | 'duplicates' | 'unique';

const lc = (s: string) => s.toLowerCase();
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** Types a primary key cannot contain. */
const NOT_KEYABLE: readonly DataType[] = ['memo', 'ole', 'hyperlink'];

export class DesignModel {
  /** '' while the table is new and has not been named. */
  name: string;
  fields: FieldDef[];
  indexes: IndexDef[];
  description?: string;
  validationRule?: string;
  validationText?: string;
  private baseline = '';

  /** `def`: the table as it is stored, or null for a new table. */
  constructor(def: TableDef | null) {
    this.name = '';
    this.fields = [];
    this.indexes = [];
    this.load(def);
  }

  private loadedName: string | null = null;

  get isNew(): boolean { return this.loadedName === null; }

  /** Replaces the state with `def` (after a save, so source names are the new names) and clears `dirty`. */
  load(def: TableDef | null): void {
    const d = def ? clone(def) : { name: '', fields: [], indexes: [] } as TableDef;
    this.loadedName = def ? def.name : null;
    this.name = d.name;
    this.fields = d.fields.map(f => ({ ...f, sourceName: f.name }));
    this.indexes = d.indexes;
    this.description = d.description;
    this.validationRule = d.validationRule;
    this.validationText = d.validationText;
    this.baseline = this.snapshot();
  }

  /** Fields that were renamed since the last load: [old name, new name] (their data and references follow). */
  fieldRenames(): Array<[string, string]> {
    const out: Array<[string, string]> = [];
    for (const f of this.fields) {
      if (f.sourceName && f.name.trim() && f.sourceName.toLowerCase() !== f.name.trim().toLowerCase()) out.push([f.sourceName, f.name.trim()]);
    }
    return out;
  }

  /** An empty row: no name, no description and nothing changed from a fresh field (such rows are ignored on save). */
  isBlankRow(i: number): boolean {
    const f = this.fields[i];
    if (!f || f.name.trim() || f.description) return false;
    const { sourceName: _s, ...rest } = f;
    void _s;
    return JSON.stringify(rest) === JSON.stringify(newField(''));
  }

  /** Removes the empty rows (before saving). */
  stripBlankRows(): void {
    this.fields = this.fields.filter((_, i) => !this.isBlankRow(i));
  }

  /** Makes sure there are rows (empty ones if need be) up to position `i`, so a field can be entered there. */
  padTo(i: number): void {
    while (this.fields.length <= i) this.fields.push({ ...newField(''), sourceName: '' });
  }

  private snapshot(): string {
    const fields = this.fields.filter((_, i) => !this.isBlankRow(i));
    return JSON.stringify([this.name, fields, this.indexes, this.description, this.validationRule, this.validationText]);
  }

  get dirty(): boolean { return this.snapshot() !== this.baseline; }

  // -- fields ---------------------------------------------------------------------------------------------------------

  /** Adds a field at `at` (default: the end). Returns its position. */
  addField(name: string, type: DataType = 'text', at = this.fields.length): number {
    const pos = Math.max(0, Math.min(this.fields.length, at));
    this.fields.splice(pos, 0, { ...newField(name, type), sourceName: '' });
    return pos;
  }

  /** The first free "Field1", "Field2" ... */
  freshFieldName(): string {
    for (let n = 1; ; n++) if (!this.fields.some(f => lc(f.name) === `field${n}`)) return `Field${n}`;
  }

  /** Insert Rows: `count` unnamed fields before position `at`. */
  insertRows(at: number, count = 1): void {
    for (let k = 0; k < count; k++) this.fields.splice(at, 0, { ...newField(''), sourceName: '' });
  }

  /** Removes the fields at `positions`; indexes lose them too (an index left without fields goes away). */
  deleteFields(positions: number[]): void {
    const gone = new Set(positions.map(p => this.fields[p]).filter(Boolean));
    const names = new Set([...gone].map(f => lc(f.name)));
    this.fields = this.fields.filter(f => !gone.has(f));
    this.indexes = this.indexes
      .map(ix => ({ ...ix, fields: ix.fields.filter(x => !names.has(lc(x.name))) }))
      .filter(ix => ix.fields.length);
  }

  /** Moves the fields at `positions` (keeping their order) to sit before position `to` (fields.length: the end). Returns their new positions. */
  moveFields(positions: number[], to: number): number[] {
    const sorted = [...new Set(positions)].sort((a, b) => a - b);
    const moved = sorted.map(p => this.fields[p]);
    const rest = this.fields.filter(f => !moved.includes(f));
    const at = this.fields.slice(0, to).filter(f => !moved.includes(f)).length;
    rest.splice(at, 0, ...moved);
    this.fields = rest;
    return moved.map(f => rest.indexOf(f));
  }

  /** Renames field `i`; indexes (and a field-named index) follow. */
  setName(i: number, name: string): void {
    const f = this.fields[i];
    const old = f.name;
    if (old === name) return;
    f.name = name;
    for (const ix of this.indexes) {
      for (const x of ix.fields) if (lc(x.name) === lc(old)) x.name = name;
      if (ix.fields.length === 1 && !ix.primary && lc(ix.name) === lc(old)) ix.name = name;
    }
  }

  /** A new Data Type keeps the properties that still apply (see normalizeField); defaults of the new type fill gaps. */
  setType(i: number, type: DataType): void {
    const old = this.fields[i];
    if (old.type === type) return;
    const fresh = newField(old.name, type);
    const next: FieldDef = { ...old, type };
    // a Default Value or Format of another type means little here: start from the new type's own
    delete next.defaultValue;
    if (!formatsFor(type).includes(old.format ?? '')) delete next.format;
    delete next.decimalPlaces;
    for (const k of ['size', 'numberSize', 'defaultValue', 'format'] as const) if (next[k] === undefined && fresh[k] !== undefined) Object.assign(next, { [k]: fresh[k] });
    this.fields[i] = normalizeField(next);
    this.dropLookupIfUnfit(i);
  }

  private dropLookupIfUnfit(i: number): void {
    const f = this.fields[i];
    if (f.lookup && f.type === 'yesno' && f.lookup.displayControl === 'listbox') delete f.lookup;
  }

  /** Changes properties of field `i`; they are normalised for its type. */
  patch(i: number, props: Partial<FieldDef>): void {
    const merged = { ...this.fields[i], ...props } as FieldDef;
    for (const k of Object.keys(props) as (keyof FieldDef)[]) if (props[k] === undefined) delete merged[k];
    this.fields[i] = normalizeField(merged);
  }

  // -- keys and indexes -----------------------------------------------------------------------------------------------

  /** The positions of the fields in the primary key. */
  keyPositions(): Set<number> {
    const pk = primaryKey(this.toDef());
    const names = new Set((pk?.fields ?? []).map(x => lc(x.name)));
    return new Set(this.fields.flatMap((f, i) => (names.has(lc(f.name)) ? [i] : [])));
  }

  /** The Primary Key button: the selected fields become the key, or, when they already are exactly the key, there is none. */
  togglePrimaryKey(positions: number[]): void {
    const sel = [...new Set(positions)].filter(p => this.fields[p]?.name).sort((a, b) => a - b);
    if (!sel.length) return;
    const key = this.keyPositions();
    const same = key.size === sel.length && sel.every(p => key.has(p));
    this.indexes = this.indexes.filter(ix => !ix.primary);
    if (same) return;
    this.indexes.unshift({ name: 'PrimaryKey', primary: true, unique: true, fields: sel.map(p => ({ name: this.fields[p].name })) });
  }

  /** "Create one now": an existing AutoNumber field becomes the key, otherwise an AutoNumber "ID" is added on top. */
  ensurePrimaryKey(): void {
    if (primaryKey(this.toDef())) return;
    let at = this.fields.findIndex(f => f.type === 'autonumber');
    if (at < 0) {
      let name = 'ID';
      for (let n = 1; this.fields.some(f => lc(f.name) === lc(name)); n++) name = `ID${n}`;
      this.fields.unshift({ ...newField(name, 'autonumber'), sourceName: '' });
      at = 0;
    }
    this.togglePrimaryKey([at]);
  }

  indexed(i: number): Indexed {
    return fieldIndexed(this.toDef(), this.fields[i].name);
  }

  /** The Indexed property: edits the field's own single-field index (the primary key is changed with Primary Key only). */
  setIndexed(i: number, mode: Indexed): void {
    const name = this.fields[i].name;
    const own = this.indexes.findIndex(ix => !ix.primary && ix.fields.length === 1 && lc(ix.fields[0].name) === lc(name));
    if (own >= 0) this.indexes.splice(own, 1);
    if (mode === 'no') return;
    let ixName = name;
    for (let n = 1; this.indexes.some(x => lc(x.name) === lc(ixName)); n++) ixName = `${name}${n}`;
    this.indexes.push({ name: ixName, fields: [{ name }], ...(mode === 'unique' ? { unique: true } : {}) });
  }

  /** Whether the Indexed property can be changed: not on the key's only field. */
  indexedLocked(i: number): boolean {
    const pk = primaryKey(this.toDef());
    return !!pk && pk.fields.length === 1 && lc(pk.fields[0].name) === lc(this.fields[i].name);
  }

  setIndexes(list: IndexDef[]): void {
    this.indexes = clone(list);
  }

  // -- the result -----------------------------------------------------------------------------------------------------

  /** The table as the store takes it: field source names kept (new fields: ''), indexes as edited. */
  toDef(): TableDef {
    const def: TableDef = { name: this.name, fields: clone(this.fields), indexes: clone(this.indexes) };
    if (this.description) def.description = this.description;
    if (this.validationRule) def.validationRule = this.validationRule;
    if (this.validationText) def.validationText = this.validationText;
    return def;
  }

  /** The def for a table that does not exist yet: nothing refers to an earlier column. */
  toNewDef(): TableDef {
    const def = this.toDef();
    def.fields = def.fields.map(({ sourceName: _s, ...f }) => (void _s, f));
    return def;
  }

  /** Why this design cannot be saved (empty when it can), in the order a user would meet them. */
  problems(): string[] {
    const out: string[] = [];
    this.fields.forEach((f, i) => { if (!f.name.trim() && !this.isBlankRow(i)) out.push(`Field ${i + 1} has no name. Enter a field name or delete the row.`); });
    for (const f of this.fields) {
      const p = f.validationRule ? ruleProblem(f.validationRule, true) : null;
      if (p) out.push(`${f.name}: ${p}`);
    }
    const tp = this.validationRule ? ruleProblem(this.validationRule, false) : null;
    if (tp) out.push(`Table properties: ${tp}`);
    const named = this.fields.filter(f => f.name.trim());
    const def = { ...this.toDef(), name: this.name || 'Table1', fields: named };
    for (const m of validateTableDef(def)) if (!out.includes(m)) out.push(m);
    return out;
  }

  /** The problems `indexes` would add to this design (the Indexes dialog checks before it accepts). */
  indexProblems(indexes: IndexDef[]): string[] {
    const base = { name: 'T', fields: this.fields.filter(f => f.name.trim()) };
    const without = validateTableDef({ ...base, indexes: [] });
    return validateTableDef({ ...base, indexes }).filter(m => !without.includes(m));
  }

  /** Whether `positions` hold a field that cannot be in a primary key (so the button can say so). */
  keyBlocked(positions: number[]): boolean {
    return positions.some(p => this.fields[p] && NOT_KEYABLE.includes(this.fields[p].type));
  }
}
