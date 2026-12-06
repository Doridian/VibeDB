// Name AutoCorrect for the Query Design view's stored state: table and field renames, applied to the plain data
// (see designTypes.ts) so a renamed query keeps its layout. Unknown shapes are returned as they were.

import { renameFieldInExpr } from '../jetSql';
import { same, splitAlias, type DesignData } from './designTypes';

const isDesign = (x: unknown): x is DesignData => {
  const d = x as DesignData | null;
  return !!d && typeof d.kind === 'string' && Array.isArray(d.tables) && Array.isArray(d.joins) && Array.isArray(d.columns);
};

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/** The design with table (or query) `from` named `to`. */
export function renameTableInDesign(design: unknown, from: string, to: string): unknown {
  if (!isDesign(design)) return design;
  const d = clone(design) as DesignData;
  const aliasChange = new Map<string, string>();
  for (const t of d.tables) {
    if (!same(t.source, from)) continue;
    t.source = to;
    if (same(t.alias, from)) { aliasChange.set(t.alias.toLowerCase(), to); t.alias = to; }
  }
  const al = (a: string) => aliasChange.get(a.toLowerCase()) ?? a;
  for (const j of d.joins) { j.left = al(j.left); j.right = al(j.right); }
  for (const c of d.columns) c.table = al(c.table);
  if (same(d.target, from)) d.target = to;
  return d;
}

/** The design with field `from` of table `table` named `to`. */
export function renameFieldInDesign(design: unknown, table: string, from: string, to: string): unknown {
  if (!isDesign(design)) return design;
  const d = clone(design) as DesignData;
  const aliases = new Set(d.tables.filter(t => same(t.source, table)).map(t => t.alias.toLowerCase()));
  if (!aliases.size) return d;
  for (const j of d.joins) {
    if (aliases.has(j.left.toLowerCase()) && same(j.leftField, from)) j.leftField = to;
    if (aliases.has(j.right.toLowerCase()) && same(j.rightField, from)) j.rightField = to;
  }
  for (const c of d.columns) {
    if (c.table && aliases.has(c.table.toLowerCase())) {
      const { alias, expr } = splitAlias(c.field);
      if (same(expr.replace(/^\[|\]$/g, ''), from)) {
        const name = /^[A-Za-z_]\w*$/.test(to) ? to : `[${to}]`;
        c.field = alias ? `${alias}: ${name}` : name;
      }
    } else if (!c.table && c.field) c.field = renameFieldInExpr(c.field, from, to);
    if (aliases.size && c.updateTo) c.updateTo = renameFieldInExpr(c.updateTo, from, to);
  }
  return d;
}
