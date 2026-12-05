// Jet SQL back into the grid, for what designToSql writes and the common hand-written statements. Returns null for
// anything the grid cannot show (UNION, a subquery in FROM, joins on more than equal fields, conditions that are not
// "field <operator> value" at the top level ...): the query then opens in SQL view only.

import { defaultSize, freeSlot } from '../../relationships/layoutModel';
import { tokenize, isSym, isWord, splitBoolean, splitCommas, textOf, unwrap, type Tok } from './sqlTokens';
import {
  AGGREGATES, autoAlias, baseExpr, isAggregate, newColumn, newDesign, normExpr, parseRef, same, splitAlias, unbracket, usesTotals,
  type DesignData, type DesignJoin, type DesignKind, type DesignTable, type GridColumn, type TotalOp,
} from './designTypes';

const KEYS = ['TRANSFORM', 'SELECT', 'INTO', 'FROM', 'WHERE', 'HAVING', 'PIVOT', 'UPDATE', 'SET', 'DELETE'];

const CANNOT = Symbol('cannot represent');
const fail = (): never => { throw CANNOT; };

export function sqlToDesign(sql: string): DesignData | null {
  const toks = tokenize(sql);
  const clauses = toks?.length ? splitClauses(toks) : null;
  if (!clauses) return null;
  try {
    return new Reader(sql, clauses).read();
  } catch (e) {
    if (e === CANNOT) return null;
    throw e;
  }
}

type Clauses = Map<string, Tok[]>;

/** The statement cut at its top-level keywords; null for UNION, repeated clauses or text before the first keyword. */
function splitClauses(toks: Tok[]): Clauses | null {
  const out: Clauses = new Map();
  let key: string | null = null;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.depth === 0 && t.t === 'word') {
      const w = t.s.toUpperCase();
      if (w === 'UNION') return null;
      const two = (w === 'GROUP' || w === 'ORDER') && isWord(toks[i + 1], 'BY') ? `${w} BY` : w === 'INSERT' && isWord(toks[i + 1], 'INTO') ? 'INSERT INTO' : null;
      const k = two ?? (KEYS.includes(w) ? w : null);
      if (k) {
        if (out.has(k)) return null;
        out.set(k, []);
        key = k;
        if (two) i++;
        continue;
      }
    }
    if (!key) return null;
    out.get(key)!.push(t);
  }
  return out;
}

const AGG_CALL = new RegExp(`^(${AGGREGATES.join('|')})\\s*\\(`, 'i');
const AGG_ANY = new RegExp(`\\b(${AGGREGATES.join('|')})\\s*\\(`, 'i');

/** `Sum(x)` into the operation and `x`; null when the text is not exactly one aggregate call. */
function aggregateOf(text: string): { op: TotalOp; inner: string } | null {
  const m = AGG_CALL.exec(text);
  const toks = m && tokenize(text);
  if (!m || !toks) return null;
  const open = toks.findIndex(t => isSym(t, '('));
  const close = toks.findIndex((t, i) => i > open && isSym(t, ')') && t.depth === toks[open].depth);
  if (close !== toks.length - 1) return null;
  const op = AGGREGATES.find(a => a.toLowerCase() === m[1].toLowerCase())!;
  return { op, inner: textOf(text, toks.slice(open + 1, close)) };
}

/** The index of the comparison operator of `x <op> y` (a symbol, Like, Between, In, Is, Not Like ...), or -1. */
function operatorAt(toks: Tok[]): number {
  for (let i = 1; i < toks.length; i++) {
    const t = toks[i];
    if (t.depth !== toks[0].depth) continue;
    if (t.t === 'sym' && ['=', '<>', '<', '>', '<=', '>='].includes(t.s)) return i;
    if (t.t === 'word' && /^(like|between|in|is)$/i.test(t.s)) return i;
    if (isWord(t, 'NOT') && /^(like|between|in)$/i.test(toks[i + 1]?.s ?? '')) return i;
  }
  return -1;
}

class Reader {
  private d: DesignData = newDesign();

  constructor(private readonly sql: string, private readonly c: Clauses) {}

  private text = (toks: Tok[]) => textOf(this.sql, toks);
  private get(key: string): Tok[] | undefined { return this.c.get(key); }

  read(): DesignData | null {
    const c = this.c;
    if (c.has('TRANSFORM')) return this.crosstab();
    if (c.has('UPDATE')) return this.update();
    if (c.has('INSERT INTO')) return this.append();
    if (c.has('DELETE')) return this.deleteQuery();
    if (c.has('SELECT')) return this.select();
    return null;
  }

  // -- FROM ------------------------------------------------------------------------------------------------------------

  private readFrom(toks: Tok[] | undefined): void {
    if (!toks) return;
    const p = new FromParser(this.sql, toks);
    if (!p.parse()) fail();
    this.d.tables = p.tables;
    this.d.joins = p.joins;
    const placed: { name: string; x: number; y: number; width: number; height: number }[] = [];
    const size = defaultSize(8);
    for (const t of this.d.tables) {
      const at = freeSlot(placed, size);
      placed.push({ name: t.alias, ...at, ...size });
      Object.assign(t, at, { width: size.width, height: 0 });
    }
  }

  // -- columns ---------------------------------------------------------------------------------------------------------

  /** A column for the field text `expr`, with `alias` in front when it has one. */
  private column(expr: string, alias = ''): GridColumn {
    const col = newColumn();
    const ref = parseRef(expr);
    const table = ref && this.d.tables.find(t => same(t.alias, ref.table));
    if (table) col.table = table.alias;
    const name = table ? ref.name : expr;
    col.field = alias ? `${alias}: ${name}` : name;
    return col;
  }

  /** A select-list item as a column: `expr [AS alias]`, aggregates split into the Total row when totals are on. */
  private itemColumn(toks: Tok[], totals: boolean): GridColumn {
    let expr = toks, alias = '';
    const n = toks.length;
    if (n > 2 && isWord(toks[n - 2], 'AS') && toks[n - 1].depth === toks[0].depth) { expr = toks.slice(0, n - 2); alias = unbracket(toks[n - 1].s); }
    const text = this.text(expr);
    const agg = totals ? aggregateOf(text) : null;
    if (agg) {
      const col = this.column(agg.inner, alias === autoAlias(agg.op, agg.inner) ? '' : alias);
      col.total = agg.op;
      return col;
    }
    const col = this.column(text, alias);
    if (totals) col.total = AGG_ANY.test(text) ? 'Expression' : 'Group By';
    return col;
  }

  /** The values a column answers to in conditions and ORDER BY, as normalized text. */
  private keys(col: GridColumn, totals: boolean): string[] {
    const base = baseExpr(col);
    const agg = totals && isAggregate(col.total);
    const alias = splitAlias(col.field).alias || (agg ? autoAlias(col.total, base) : '');
    return [agg ? `${col.total}(${base})` : base, base, alias].filter(Boolean).map(normExpr);
  }

  private find(text: string, pick: (c: GridColumn) => boolean = () => true): GridColumn | undefined {
    const want = normExpr(text), totals = usesTotals(this.d);
    return this.d.columns.find(col => pick(col) && this.keys(col, totals).includes(want));
  }

  /** A column that only carries a condition, a sort or a grouping: not shown. */
  private extra(text: string, total: TotalOp): GridColumn {
    const agg = usesTotals(this.d) ? aggregateOf(text) : null;
    const col = agg ? this.column(agg.inner) : this.column(text);
    col.show = false;
    col.total = agg ? agg.op : total;
    this.d.columns.push(col);
    return col;
  }

  private readSelectHead(toks: Tok[]): Tok[] {
    let i = 0;
    if (isWord(toks[i], 'DISTINCT') || isWord(toks[i], 'DISTINCTROW')) { this.d.unique = true; i++; }
    if (isWord(toks[i], 'TOP') && toks[i + 1]?.t === 'num') {
      const pct = isWord(toks[i + 2], 'PERCENT');
      this.d.top = toks[i + 1].s + (pct ? '%' : '');
      i += pct ? 3 : 2;
    }
    return toks.slice(i);
  }

  private readSelectList(toks: Tok[]): void {
    const items = splitCommas(this.readSelectHead(toks));
    const totals = this.c.has('GROUP BY') || items.some(i => AGG_ANY.test(this.text(i)));
    this.d.totals = totals;
    this.d.columns = items.map(i => this.itemColumn(i, totals));
  }

  // -- criteria, grouping, order ---------------------------------------------------------------------------------------

  /** Puts WHERE / HAVING conditions into the criteria rows: one OR group per row, one AND term per column. */
  private readConditions(toks: Tok[] | undefined, having: boolean): void {
    if (!toks) return;
    splitBoolean(unwrap(toks), 'OR').forEach((group, row) => {
      for (const t of splitBoolean(unwrap(group), 'AND')) this.addTerm(unwrap(t), row, having);
    });
  }

  private addTerm(toks: Tok[], row: number, having: boolean): void {
    const parts = splitBoolean(toks, 'OR').map(a => this.splitTerm(unwrap(a)));
    const left = parts[0].left;
    if (parts.some(p => normExpr(p.left) !== normExpr(left))) fail();
    const totals = usesTotals(this.d);
    const col = having ? this.find(left) ?? this.extra(left, 'Group By')
      : this.find(left, c => !totals || c.total === 'Where') ?? this.extra(left, 'Where');
    const rest = parts.map(p => p.rest).join(' Or ');
    while (col.criteria.length <= row) col.criteria.push('');
    col.criteria[row] = col.criteria[row] ? `${col.criteria[row]} And ${rest}` : rest;
  }

  /** `Orders.Total > 5` into `Orders.Total` and `>5`; an equality drops its "=". */
  private splitTerm(toks: Tok[]): { left: string; rest: string } {
    const i = operatorAt(toks);
    if (i < 0) fail();
    const left = this.text(toks.slice(0, i)), op = toks[i];
    const operand = this.text(toks.slice(i + 1));
    if (op.t !== 'sym') return { left, rest: this.text(toks.slice(i)) };
    return { left, rest: op.s === '=' ? operand : `${op.s}${operand}` };
  }

  private readGroupBy(toks: Tok[] | undefined): void {
    if (!toks) return;
    for (const g of splitCommas(toks)) {
      const text = this.text(g);
      if (!this.find(text, c => c.total === 'Group By')) this.extra(text, 'Group By');
    }
  }

  private readOrderBy(toks: Tok[] | undefined): void {
    if (!toks) return;
    for (const item of splitCommas(toks)) {
      const last = item[item.length - 1];
      const desc = isWord(last, 'DESC'), dir = desc || isWord(last, 'ASC');
      const text = this.text(dir ? item.slice(0, -1) : item);
      const col = this.find(text) ?? this.extra(text, 'Group By');
      col.sort = desc ? 'Descending' : 'Ascending';
    }
  }

  // -- statements ------------------------------------------------------------------------------------------------------

  private selectBody(kind: DesignKind): DesignData {
    this.d.kind = kind;
    this.readFrom(this.get('FROM'));
    this.readSelectList(this.get('SELECT') ?? fail());
    this.readConditions(this.get('WHERE'), false);
    this.readGroupBy(this.get('GROUP BY'));
    this.readConditions(this.get('HAVING'), true);
    this.readOrderBy(this.get('ORDER BY'));
    return this.d;
  }

  private select(): DesignData {
    const into = this.get('INTO');
    if (!into) return this.selectBody('select');
    this.d.target = unbracket(this.text(into));
    return this.selectBody('maketable');
  }

  private crosstab(): DesignData {
    const transform = this.get('TRANSFORM') ?? fail(), pivot = this.get('PIVOT') ?? fail();
    if (pivot.some(t => isWord(t, 'IN') && t.depth === 0)) fail();
    this.d.kind = 'crosstab';
    this.d.totals = true;
    this.readFrom(this.get('FROM'));
    const value = this.itemColumn(transform, true);
    const rows = splitCommas(this.readSelectHead(this.get('SELECT') ?? fail())).map(i => this.itemColumn(i, true));
    const heading = this.column(this.text(pivot));
    if (!isAggregate(value.total)) fail();
    rows.forEach(c => { c.crosstab = 'Row Heading'; c.total = 'Group By'; });
    heading.crosstab = 'Column Heading';
    value.crosstab = 'Value';
    this.d.columns = [...rows, heading, value];
    this.readConditions(this.get('WHERE'), false);
    this.readGroupBy(this.get('GROUP BY'));
    this.readConditions(this.get('HAVING'), true);
    this.readOrderBy(this.get('ORDER BY'));
    return this.d;
  }

  private update(): DesignData {
    this.d.kind = 'update';
    this.readFrom(this.get('UPDATE'));
    for (const set of splitCommas(this.get('SET') ?? fail())) {
      const eq = set.findIndex(t => isSym(t, '=') && t.depth === set[0].depth);
      if (eq < 1) fail();
      const col = this.column(this.text(set.slice(0, eq)));
      col.updateTo = this.text(set.slice(eq + 1));
      this.d.columns.push(col);
    }
    this.readConditions(this.get('WHERE'), false);
    return this.d;
  }

  private append(): DesignData {
    const head = this.get('INSERT INTO') ?? fail();
    const open = head.findIndex(t => isSym(t, '('));
    if (open < 1 || !isSym(head[head.length - 1], ')')) fail();
    this.d.target = unbracket(this.text(head.slice(0, open)));
    const names = splitCommas(head.slice(open + 1, -1)).map(n => unbracket(this.text(n)));
    this.selectBody('append');
    if (names.length !== this.d.columns.length) fail();
    this.d.columns.forEach((c, i) => { c.appendTo = names[i]; });
    return this.d;
  }

  private deleteQuery(): DesignData {
    this.d.kind = 'delete';
    this.d.totals = true;
    this.readFrom(this.get('FROM') ?? fail());
    const target = this.text(this.get('DELETE') ?? []);
    const col = this.column(parseRef(target) ? target : `${this.d.tables[0]?.alias ?? fail()}.*`);
    col.total = 'From';
    this.d.columns = [col];
    this.readConditions(this.get('WHERE'), false);
    return this.d;
  }
}

const JOIN_WORDS = ['INNER', 'LEFT', 'RIGHT', 'JOIN', 'ON', 'OUTER', 'CROSS', 'FULL'];
type Ref = { table: string; name: string };

/** FROM as tables and joins: `A`, `A AS B`, `(A INNER JOIN B ON A.x = B.y) LEFT JOIN C ON ...`, comma separated. */
class FromParser {
  readonly tables: DesignTable[] = [];
  readonly joins: DesignJoin[] = [];
  private i = 0;

  constructor(private readonly sql: string, private readonly t: Tok[]) {}

  parse(): boolean {
    do { if (!this.item()) return false; } while (this.eat(','));
    return this.i === this.t.length;
  }

  private eat(s: string): boolean {
    const t = this.t[this.i];
    if (t && (isSym(t, s) || isWord(t, s))) { this.i++; return true; }
    return false;
  }

  /** One group of joined tables; returns the aliases in it. */
  private item(): string[] | null {
    let left = this.primary();
    while (left) {
      const type = this.joinType();
      if (type === null) return left;
      const right = this.primary();
      if (!right || !this.eat('ON')) return null;
      const conds = this.condition();
      if (!conds || !this.addJoins(conds, left, right, type)) return null;
      left = [...left, ...right];
    }
    return null;
  }

  /** The condition's left field is the one in the left group; the other way round it is swapped. */
  private addJoins(conds: [Ref, Ref][], left: string[], right: string[], type: 1 | 2 | 3): boolean {
    const inside = (g: string[], r: Ref) => g.some(x => same(x, r.table));
    for (const [a, b] of conds) {
      const [l, r] = inside(left, a) ? [a, b] : [b, a];
      if (!inside(left, l) || !inside(right, r)) return false;
      this.joins.push({ left: l.table, leftField: l.name, right: r.table, rightField: r.name, type });
    }
    return true;
  }

  private joinType(): 1 | 2 | 3 | null {
    const w = this.t[this.i]?.s.toUpperCase();
    const type = w === 'INNER' || w === 'JOIN' ? 1 : w === 'LEFT' ? 2 : w === 'RIGHT' ? 3 : null;
    if (type === null || this.t[this.i].t !== 'word') return null;
    if (w !== 'JOIN') { this.i++; this.eat('OUTER'); }
    if (!this.eat('JOIN')) this.i = this.t.length + 1;
    return type;
  }

  private primary(): string[] | null {
    const t = this.t[this.i];
    if (!t) return null;
    if (isSym(t, '(')) {
      if (isWord(this.t[this.i + 1], 'SELECT')) return null;
      this.i++;
      const inner = this.item();
      return inner && this.eat(')') ? inner : null;
    }
    if (t.t !== 'word' && t.t !== 'br') return null;
    this.i++;
    const source = unbracket(t.s);
    let alias = source;
    const next = this.t[this.i];
    if (this.eat('AS')) alias = unbracket(this.t[this.i++]?.s ?? '');
    else if (next?.t === 'word' && !JOIN_WORDS.includes(next.s.toUpperCase())) { alias = next.s; this.i++; }
    if (!alias || this.tables.some(x => same(x.alias, alias))) return null;
    this.tables.push({ source, alias, x: 0, y: 0, width: 0, height: 0 });
    return [alias];
  }

  /** The `a.f = b.g [AND ...]` after ON, up to the next join, closing parenthesis or comma. */
  private condition(): [Ref, Ref][] | null {
    const start = this.i;
    let depth = 0;
    for (; this.i < this.t.length; this.i++) {
      const t = this.t[this.i];
      if (isSym(t, '(')) depth++;
      else if (isSym(t, ')')) { if (depth === 0) break; depth--; }
      else if (depth === 0 && (isSym(t, ',') || (t.t === 'word' && ['INNER', 'LEFT', 'RIGHT', 'JOIN'].includes(t.s.toUpperCase())))) break;
    }
    const out: [Ref, Ref][] = [];
    for (const part of splitBoolean(unwrap(this.t.slice(start, this.i)), 'AND')) {
      const eq = unwrap(part);
      const at = eq.findIndex(t => isSym(t, '='));
      const a = at > 0 && parseRef(textOf(this.sql, eq.slice(0, at))), b = at > 0 && parseRef(textOf(this.sql, eq.slice(at + 1)));
      if (!a || !b || a.name === '*' || b.name === '*') return null;
      out.push([a, b]);
    }
    return out.length ? out : null;
  }
}
