// The editable QBE design: what the Design view changes (tables, joins, grid columns, query type and properties), with
// no DOM. designToSql / sqlToDesign (the SQL in both directions) live next to it and are re-exported here.

import { defaultSize, freeSlot } from '../../relationships/layoutModel';
import type { Relationship } from '../../schema/relationshipTypes';
import {
  newColumn, newDesign, parseRef, same, splitAlias, unbracket,
  type DesignData, type DesignJoin, type DesignKind, type DesignTable, type GridColumn, type TotalOp,
} from './designTypes';

export { designToSql } from './designToSql';
export { sqlToDesign } from './sqlToDesign';
export * from './designTypes';

export type GridRow = 'field' | 'table' | 'total' | 'updateTo' | 'appendTo' | 'sort' | 'show' | 'crosstab' | 'criteria';

/** The grid rows a query type shows (the "or" rows follow Criteria). */
export function gridRows(d: DesignData): GridRow[] {
  const total = d.totals || d.kind === 'crosstab' || d.kind === 'delete';
  const rows: GridRow[] = ['field', 'table'];
  if (total) rows.push('total');
  if (d.kind === 'update') rows.push('updateTo');
  if (d.kind === 'append') rows.push('appendTo');
  if (['select', 'crosstab', 'maketable', 'append'].includes(d.kind)) rows.push('sort');
  if (['select', 'maketable'].includes(d.kind)) rows.push('show');
  if (d.kind === 'crosstab') rows.push('crosstab');
  rows.push('criteria');
  return rows;
}

const SELECT_OPS: TotalOp[] = ['Group By', 'Sum', 'Avg', 'Min', 'Max', 'Count', 'StDev', 'Var', 'First', 'Last', 'Expression', 'Where'];
export const totalOps = (kind: DesignKind): TotalOp[] => (kind === 'delete' ? ['From', 'Where'] : SELECT_OPS);

export const CROSSTAB_ROLES = ['', 'Row Heading', 'Column Heading', 'Value'] as const;

const SIMPLE_NAME = /^\[?[\p{L}\p{N}_ ]+\]?$/u;

export class DesignModel {
  data: DesignData;
  private changed = false;

  constructor(data: DesignData = newDesign()) {
    this.data = data;
  }

  get dirty(): boolean { return this.changed; }
  markSaved(): void { this.changed = false; }
  private touch(): void { this.changed = true; }

  /** The design read from SQL view replaces everything. */
  replace(data: DesignData): void {
    this.data = data;
    this.touch();
  }

  // -- tables and joins ------------------------------------------------------------------------------------------------

  table(alias: string): DesignTable | undefined { return this.data.tables.find(t => same(t.alias, alias)); }

  /** Adds a list for `source`, as "Customers_1" when the query already has one. */
  addTable(source: string, fieldCount: number): DesignTable {
    let alias = source;
    for (let n = 1; this.table(alias); n++) alias = `${source}_${n}`;
    const size = defaultSize(fieldCount);
    const boxes = this.data.tables.map(t => ({ name: t.alias, x: t.x, y: t.y, width: t.width, height: t.height || size.height }));
    const t: DesignTable = { source, alias, ...freeSlot(boxes, size), ...size };
    this.data.tables.push(t);
    this.touch();
    return t;
  }

  moveTable(alias: string, x: number, y: number): void {
    const t = this.table(alias);
    if (!t) return;
    t.x = Math.max(0, Math.round(x));
    t.y = Math.max(0, Math.round(y));
    this.touch();
  }

  resizeTable(alias: string, width: number, height: number): void {
    const t = this.table(alias);
    if (!t) return;
    t.width = Math.max(70, Math.round(width));
    t.height = Math.max(50, Math.round(height));
    this.touch();
  }

  /** Gives lists that came from SQL (no height yet) the height of their fields. */
  sizeTable(alias: string, fieldCount: number): void {
    const t = this.table(alias);
    if (t && !t.height) t.height = defaultSize(fieldCount).height;
  }

  /** Removes a list with its joins and its fields in the grid. */
  removeTable(alias: string): void {
    this.data.tables = this.data.tables.filter(t => !same(t.alias, alias));
    this.data.joins = this.data.joins.filter(j => !same(j.left, alias) && !same(j.right, alias));
    this.data.columns = this.data.columns.filter(c => !same(c.table, alias));
    this.touch();
  }

  /** Adds a join unless the same fields are joined already; returns whether it was added. */
  addJoin(j: DesignJoin): boolean {
    const dup = this.data.joins.some(x => (same(x.left, j.left) && same(x.leftField, j.leftField) && same(x.right, j.right) && same(x.rightField, j.rightField))
      || (same(x.left, j.right) && same(x.leftField, j.rightField) && same(x.right, j.left) && same(x.rightField, j.leftField)));
    if (dup || same(j.left, j.right)) return false;
    this.data.joins.push({ ...j });
    this.touch();
    return true;
  }

  setJoinType(join: DesignJoin, type: 1 | 2 | 3): void {
    join.type = type;
    this.touch();
  }

  removeJoin(join: DesignJoin): void {
    this.data.joins = this.data.joins.filter(j => j !== join);
    this.touch();
  }

  /** Joins a table that was just added to the ones it has relationships with (never to another copy of itself). */
  autoJoin(rels: Relationship[], added: DesignTable): void {
    for (const t of this.data.tables) {
      if (t === added || same(t.source, added.source)) continue;
      for (const r of rels) {
        const forward = same(r.table, t.source) && same(r.foreignTable, added.source);
        const backward = same(r.table, added.source) && same(r.foreignTable, t.source);
        if (!forward && !backward) continue;
        const [p, f] = forward ? [t, added] : [added, t];
        for (const pair of r.fields) this.addJoin({ left: p.alias, leftField: pair.field, right: f.alias, rightField: pair.foreignField, type: r.joinType });
      }
    }
  }

  // -- grid ------------------------------------------------------------------------------------------------------------

  private grow(n: number): void {
    while (this.data.columns.length < n) this.data.columns.push(newColumn());
  }

  /** The column at `i`, made when the grid is not that long yet. */
  column(i: number): GridColumn {
    this.grow(i + 1);
    return this.data.columns[i];
  }

  /** The Total / Crosstab entries a column starts with once it has a field, which depend on the query type. */
  private activate(c: GridColumn): void {
    const { kind } = this.data;
    const star = c.field.endsWith('*') && c.table !== '';
    if (kind === 'delete') c.total = star ? 'From' : 'Where';
    else if (kind === 'crosstab' && !c.crosstab) c.crosstab = 'Row Heading';
    else if (!c.table && !SIMPLE_NAME.test(splitAlias(c.field).expr) && this.data.totals) c.total = 'Expression';
  }

  /**
   * Sets a Field cell. "Customers.Name" and a bare field name that exactly one table has become table + field;
   * anything else is an expression and keeps no table. `fieldsOf` lists the fields of a list by its alias.
   */
  setField(i: number, text: string, fieldsOf: (alias: string) => string[]): void {
    const c = this.column(i);
    const wasBlank = !c.field.trim();
    const { alias, expr } = splitAlias(text);
    const [table, name] = this.resolve(expr, fieldsOf);
    c.table = table;
    c.field = alias ? `${alias}: ${name}` : name;
    if (wasBlank && c.field.trim()) this.activate(c);
    this.touch();
  }

  private resolve(expr: string, fieldsOf: (alias: string) => string[]): [string, string] {
    const ref = parseRef(expr);
    const named = ref && this.table(ref.table);
    if (named) return [named.alias, this.canonical(named.alias, ref.name, fieldsOf)];
    if (expr === '*' && this.data.tables.length === 1) return [this.data.tables[0].alias, '*'];
    if (SIMPLE_NAME.test(expr)) {
      const name = unbracket(expr).trim();
      const owners = this.data.tables.filter(t => fieldsOf(t.alias).some(f => same(f, name)));
      if (owners.length === 1) return [owners[0].alias, this.canonical(owners[0].alias, name, fieldsOf)];
    }
    return ['', expr.trim()];
  }

  private canonical(alias: string, name: string, fieldsOf: (alias: string) => string[]): string {
    return name === '*' ? name : fieldsOf(alias).find(f => same(f, name)) ?? name;
  }

  /** Fills a column from a field list (a drag or a double click); `at` inserts instead of appending to the last used column. */
  addField(alias: string, field: string, at?: number): number {
    const cols = this.data.columns;
    let i = at ?? cols.length;
    if (at === undefined) while (i > 0 && !cols[i - 1].field.trim()) i--;
    if (at !== undefined && cols[at]?.field.trim()) cols.splice(at, 0, newColumn());
    const c = this.column(i);
    c.table = alias;
    c.field = field;
    this.activate(c);
    this.touch();
    return i;
  }

  insertColumn(at: number): void {
    this.grow(at);
    this.data.columns.splice(at, 0, newColumn());
    this.touch();
  }

  deleteColumns(indices: number[]): void {
    this.data.columns = this.data.columns.filter((_, i) => !indices.includes(i));
    this.touch();
  }

  /** The Criteria row is 0, the "or" rows follow. */
  setCriterion(i: number, row: number, text: string): void {
    const c = this.column(i);
    while (c.criteria.length <= row) c.criteria.push('');
    c.criteria[row] = text;
    this.touch();
  }

  set<K extends 'table' | 'total' | 'sort' | 'show' | 'updateTo' | 'appendTo' | 'crosstab'>(i: number, key: K, value: GridColumn[K]): void {
    this.column(i)[key] = value;
    this.touch();
  }

  /** How many "or" rows the grid shows: those in use plus one to type into (at least two). */
  orRows(): number {
    const used = Math.max(1, ...this.data.columns.map(c => c.criteria.reduce((n, t, i) => (t.trim() ? i + 1 : n), 0)));
    return Math.max(2, used);
  }

  // -- query type and properties ---------------------------------------------------------------------------------------

  setKind(kind: DesignKind, target = this.data.target): void {
    const d = this.data;
    const was = d.kind;
    d.kind = kind;
    d.target = target;
    for (const c of d.columns) {
      if (was === 'delete' && kind !== 'delete') c.total = 'Group By';
      if (kind === 'delete') c.total = c.field.endsWith('*') && c.table ? 'From' : 'Where';
      if (kind === 'crosstab' && c.field.trim() && !c.crosstab) c.crosstab = 'Row Heading';
    }
    if (kind === 'crosstab') {
      const value = d.columns.find(c => c.crosstab === 'Value');
      if (value && !['Sum', 'Avg', 'Min', 'Max', 'Count', 'StDev', 'Var', 'First', 'Last'].includes(value.total)) value.total = 'Sum';
    }
    this.touch();
  }

  setTotals(on: boolean): void {
    this.data.totals = on;
    for (const c of this.data.columns) if (c.total === 'From') c.total = 'Group By';
    this.touch();
  }

  setUnique(on: boolean): void {
    this.data.unique = on;
    this.touch();
  }

  /** "", "5", "25%": anything else is refused (returns false). */
  setTop(text: string): boolean {
    const t = text.trim().replace(/^all$/i, '');
    if (t && !/^\d+%?$/.test(t)) return false;
    this.data.top = t;
    this.touch();
    return true;
  }
}
