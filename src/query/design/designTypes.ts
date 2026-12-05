// The Query Design view's state as plain data (it is stored as the query's `design`), and the small helpers on it that
// both directions of the SQL translation share. No DOM here.

export type DesignKind = 'select' | 'crosstab' | 'maketable' | 'update' | 'append' | 'delete';

export type TotalOp = 'Group By' | 'Sum' | 'Avg' | 'Min' | 'Max' | 'Count' | 'StDev' | 'Var' | 'First' | 'Last' | 'Expression' | 'Where' | 'From';
export const AGGREGATES: TotalOp[] = ['Sum', 'Avg', 'Min', 'Max', 'Count', 'StDev', 'Var', 'First', 'Last'];
export const isAggregate = (op: TotalOp | null): boolean => op !== null && AGGREGATES.includes(op);

export type CrosstabRole = '' | 'Row Heading' | 'Column Heading' | 'Value';
export type SortOrder = '' | 'Ascending' | 'Descending';

export interface DesignTable {
  /** The table or query it reads. */
  source: string;
  /** What the query calls it: the source name, or "Customers_1" for a second copy. */
  alias: string;
  x: number; y: number; width: number;
  /** 0 = not sized yet (the window sizes it once it knows the field count). */
  height: number;
}

/** `left.leftField = right.rightField`; `left` / `right` are aliases. Type 1 inner, 2 all rows of left, 3 all rows of right. */
export interface DesignJoin { left: string; leftField: string; right: string; rightField: string; type: 1 | 2 | 3 }

export interface GridColumn {
  /** "Name", "*", or an expression, with an optional "Alias: " in front. With `table` set it is a plain field name. */
  field: string;
  /** The alias of the table the field belongs to; '' for expressions. */
  table: string;
  total: TotalOp;
  sort: SortOrder;
  show: boolean;
  /** The Criteria row, then the "or" rows. */
  criteria: string[];
  updateTo: string;
  appendTo: string;
  crosstab: CrosstabRole;
}

export interface DesignData {
  kind: DesignKind;
  tables: DesignTable[];
  joins: DesignJoin[];
  columns: GridColumn[];
  /** The Totals button (a crosstab or a delete query always has a Total row). */
  totals: boolean;
  /** Properties: Unique Values. */
  unique: boolean;
  /** Properties: Top Values, '' (All), "5" or "25%". */
  top: string;
  /** Make-Table's new table, Append's destination. */
  target: string;
}

export const newColumn = (): GridColumn => ({
  field: '', table: '', total: 'Group By', sort: '', show: true, criteria: [''], updateTo: '', appendTo: '', crosstab: '',
});

export const newDesign = (): DesignData => ({ kind: 'select', tables: [], joins: [], columns: [], totals: false, unique: false, top: '', target: '' });

export const usesTotals = (d: DesignData): boolean => d.totals || d.kind === 'crosstab' || d.kind === 'delete';

export const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

const IDENT = /^[\p{L}_][\p{L}\p{N}_]*$/u;
export const quoteIdent = (name: string): string => (IDENT.test(name) ? name : `[${name}]`);
export const unbracket = (s: string): string => (s.startsWith('[') && s.endsWith(']') ? s.slice(1, -1) : s);

const ALIAS = /^(\[[^\]]+\]|[\p{L}_][\p{L}\p{N}_ ]*?)\s*:\s*(.+)$/su;

/** "Total: Price * Qty" into the alias and the expression after it. */
export function splitAlias(field: string): { alias: string; expr: string } {
  const m = ALIAS.exec(field.trim());
  return m ? { alias: unbracket(m[1]).trim(), expr: m[2].trim() } : { alias: '', expr: field.trim() };
}

/** The SQL of a column's field without its alias: "Orders.Total", "[Order Details].*", or the expression. */
export function baseExpr(c: GridColumn): string {
  const { expr } = splitAlias(c.field);
  if (!c.table) return expr;
  return `${quoteIdent(c.table)}.${expr === '*' ? '*' : quoteIdent(unbracket(expr))}`;
}

/** The name Jet gives an aggregate column when it has none: "SumOfTotal". */
export function autoAlias(op: TotalOp, base: string): string {
  const name = unbracket(base.includes('.') ? base.slice(base.lastIndexOf('.') + 1) : base);
  return /^[\p{L}\p{N}_ ]+$/u.test(name) ? `${op}Of${name}` : '';
}

/** A grid column that does something: blank columns are only there to be filled. */
export const isActive = (c: GridColumn): boolean => c.field.trim() !== '';

const REF = /^(\[[^\]]+\]|[\p{L}_][\p{L}\p{N}_]*)\.(\[[^\]]+\]|[\p{L}_][\p{L}\p{N}_]*|\*)$/u;
/** "Orders.Total" / "[Order Details].[Qty]" / "T.*" into table and field names, or null for anything else. */
export function parseRef(text: string): { table: string; name: string } | null {
  const m = REF.exec(text.trim());
  return m ? { table: unbracket(m[1]), name: unbracket(m[2]) } : null;
}

/** Whitespace and identifier brackets dropped, lower case: two spellings of the same expression compare equal. */
export const normExpr = (s: string): string => s.replace(/\[([\p{L}\p{N}_]+)\]/gu, '$1').replace(/\s+/g, '').toLowerCase();
