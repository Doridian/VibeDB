// The grid as Jet SQL, written the way the classic generator writes it (clauses on their own lines, joins nested in
// parentheses, "SumOfTotal" names for aggregates). Criteria are the user's text with the field put in front.

import { splitBoolean, tokenize, textOf } from './sqlTokens';
import {
  autoAlias, baseExpr, isActive, isAggregate, quoteIdent, same, splitAlias, unbracket, usesTotals,
  type DesignData, type DesignJoin, type DesignTable, type GridColumn, type TotalOp,
} from './designTypes';

/** The Jet SQL of a design, or '' when it is not complete enough to run (no fields, no target ...). */
export function designToSql(d: DesignData): string {
  const g = new Generator({ ...d, columns: d.columns.filter(isActive) });
  switch (d.kind) {
    case 'crosstab': return g.crosstab();
    case 'update': return g.update();
    case 'append': return g.append();
    case 'delete': return g.deleteQuery();
    default: return g.select();
  }
}

/** What a criterion means for `expr`: a bare value is "= value", "Like ..." / ">5" are completed, Or / And are kept. */
export function criterionSql(expr: string, criterion: string): string {
  const toks = tokenize(criterion);
  const alts = toks ? splitBoolean(toks, 'OR').map(a => splitBoolean(a, 'AND').map(t => textOf(criterion, t))) : [[criterion.trim()]];
  const sql = alts.map(ands => ands.map(t => term(expr, t)).join(' AND '));
  return sql.length > 1 ? `(${sql.join(' OR ')})` : sql[0];
}

function term(expr: string, text: string): string {
  const sym = /^(<>|>=|<=|=|<|>)\s*(.*)$/s.exec(text);
  if (sym) return `${expr} ${sym[1]} ${sym[2]}`.trimEnd();
  if (/^not\s+(like|in|between)\b/i.test(text) || /^(like|in|between|is)\b/i.test(text)) return `${expr} ${text}`;
  if (/^not\b/i.test(text)) return `${expr} <> ${text.slice(3).trim()}`;
  if (/^null$/i.test(text)) return `${expr} Is Null`;
  return `${expr} = ${text}`;
}

const tableRef = (t: DesignTable) => (same(t.alias, t.source) ? quoteIdent(t.source) : `${quoteIdent(t.source)} AS ${quoteIdent(t.alias)}`);
const joinCond = (j: DesignJoin) => `${quoteIdent(j.left)}.${quoteIdent(j.leftField)} = ${quoteIdent(j.right)}.${quoteIdent(j.rightField)}`;

/** FROM: each connected group of tables as `(A INNER JOIN B ON ...) LEFT JOIN C ON ...`, groups separated by commas. */
export function fromSql(d: DesignData): string {
  const known = (a: string) => d.tables.some(t => same(t.alias, a));
  const joins = d.joins.filter(j => known(j.left) && known(j.right));
  const used = new Set<DesignJoin>();
  const done = new Set<string>();
  const parts: string[] = [];
  for (const t of d.tables) {
    if (done.has(t.alias.toLowerCase())) continue;
    done.add(t.alias.toLowerCase());
    let expr = tableRef(t), nested = false;
    const inside = (a: string) => done.has(a.toLowerCase());
    for (;;) {
      const first = joins.find(j => !used.has(j) && inside(j.left) !== inside(j.right));
      if (!first) break;
      const newIsRight = inside(first.left);
      const added = d.tables.find(x => same(x.alias, newIsRight ? first.right : first.left))!;
      const pair = joins.filter(j => !used.has(j) && ((same(j.left, first.left) && same(j.right, first.right)) || (same(j.left, first.right) && same(j.right, first.left))));
      pair.forEach(j => used.add(j));
      done.add(added.alias.toLowerCase());
      const kind = first.type === 1 ? 'INNER' : (first.type === 2) === newIsRight ? 'LEFT' : 'RIGHT';
      expr = `${nested ? `(${expr})` : expr} ${kind} JOIN ${tableRef(added)} ON ${pair.map(joinCond).join(' AND ')}`;
      nested = true;
    }
    for (const j of joins) if (!used.has(j) && inside(j.left) && inside(j.right)) { used.add(j); expr += ` AND ${joinCond(j)}`; }
    parts.push(expr);
  }
  return parts.join(', ');
}

class Generator {
  constructor(private readonly d: DesignData) {}

  private get totals() { return usesTotals(this.d); }

  /** What the Total row says for `c` (null without one). In a crosstab it follows from the Crosstab row. */
  private op(c: GridColumn): TotalOp | null {
    if (!this.totals) return null;
    if (this.d.kind === 'crosstab') {
      if (c.crosstab === 'Value') return isAggregate(c.total) ? c.total : 'Sum';
      return c.crosstab ? 'Group By' : c.total;
    }
    return c.total;
  }

  /** The column's value as the query computes it: `Sum(Orders.Total)`, or just the field. */
  private valueSql(c: GridColumn): string {
    const op = this.op(c), base = baseExpr(c);
    return isAggregate(op) ? `${op}(${base})` : base;
  }

  private aliasOf(c: GridColumn): string {
    const op = this.op(c);
    return splitAlias(c.field).alias || (isAggregate(op) ? autoAlias(op!, baseExpr(c)) : '');
  }

  private item(c: GridColumn, withAlias = true): string {
    const alias = withAlias ? this.aliasOf(c) : '';
    return alias ? `${this.valueSql(c)} AS ${quoteIdent(alias)}` : this.valueSql(c);
  }

  private head(): string {
    const { unique, top } = this.d;
    const t = top ? ` TOP ${top.endsWith('%') ? `${top.slice(0, -1)} PERCENT` : top}` : '';
    return `SELECT${unique ? ' DISTINCT' : ''}${t}`;
  }

  private conditions(cols: GridColumn[], expr: (c: GridColumn) => string): string {
    const rows = Math.max(0, ...cols.map(c => c.criteria.length));
    const groups: string[] = [];
    for (let i = 0; i < rows; i++) {
      const terms = cols.filter(c => c.criteria[i]?.trim()).map(c => criterionSql(expr(c), c.criteria[i].trim()));
      if (terms.length) groups.push(terms.join(' AND '));
    }
    return groups.join(' OR ');
  }

  private where(): string {
    const cols = this.totals && this.d.kind !== 'delete' ? this.d.columns.filter(c => this.op(c) === 'Where') : this.d.columns;
    const w = this.conditions(cols, baseExpr);
    return w ? `\nWHERE ${w}` : '';
  }

  private groupHaving(): string {
    const cols = this.d.columns;
    if (!this.totals || this.d.kind === 'delete') return '';
    const grouped = cols.filter(c => this.op(c) === 'Group By' && c.crosstab !== 'Column Heading');
    const having = this.conditions(cols.filter(c => this.op(c) !== 'Where'), c => this.valueSql(c));
    return (grouped.length ? `\nGROUP BY ${grouped.map(baseExpr).join(', ')}` : '') + (having ? `\nHAVING ${having}` : '');
  }

  private order(): string {
    const items = this.d.columns.filter(c => c.sort).map(c => {
      const named = c.show && this.op(c) !== 'Where' && this.aliasOf(c);
      return `${named ? quoteIdent(named) : this.valueSql(c)}${c.sort === 'Descending' ? ' DESC' : ''}`;
    });
    return items.length ? `\nORDER BY ${items.join(', ')}` : '';
  }

  private from(): string {
    const f = fromSql(this.d);
    return f ? `\nFROM ${f}` : '';
  }

  private shown(): GridColumn[] {
    return this.d.columns.filter(c => c.show && this.op(c) !== 'Where');
  }

  select(): string {
    const cols = this.shown();
    if (!cols.length) return '';
    const into = this.d.kind === 'maketable' && this.d.target ? `\nINTO ${quoteIdent(this.d.target)}` : '';
    return `${this.head()} ${cols.map(c => this.item(c)).join(', ')}${into}${this.from()}${this.where()}${this.groupHaving()}${this.order()};`;
  }

  crosstab(): string {
    const by = (r: string) => this.d.columns.filter(c => c.crosstab === r);
    const [value, pivot] = [by('Value')[0], by('Column Heading')[0]];
    const rows = by('Row Heading');
    if (!value || !pivot || !rows.length) return '';
    return `TRANSFORM ${this.item(value)}\n${this.head()} ${rows.map(c => this.item(c)).join(', ')}${this.from()}${this.where()}`
      + `${this.groupHaving()}${this.order()}\nPIVOT ${baseExpr(pivot)};`;
  }

  update(): string {
    const sets = this.d.columns.filter(c => c.updateTo.trim()).map(c => `${baseExpr(c)} = ${c.updateTo.trim()}`);
    if (!sets.length || !this.d.tables.length) return '';
    return `UPDATE ${fromSql(this.d)}\nSET ${sets.join(', ')}${this.where()};`;
  }

  append(): string {
    const cols = this.d.columns.filter(c => c.appendTo.trim());
    if (!cols.length || !this.d.target) return '';
    const names = cols.map(c => quoteIdent(unbracket(c.appendTo.trim())));
    return `INSERT INTO ${quoteIdent(this.d.target)} (${names.join(', ')})\n${this.head()} ${cols.map(c => this.item(c, false)).join(', ')}`
      + `${this.from()}${this.where()}${this.groupHaving()}${this.order()};`;
  }

  deleteQuery(): string {
    if (!this.d.tables.length) return '';
    const from = this.d.columns.find(c => c.total === 'From');
    const target = from ? from.table || this.d.tables[0].alias : this.d.tables[0].alias;
    return `DELETE ${quoteIdent(target)}.*${this.from()}${this.where()};`;
  }
}
