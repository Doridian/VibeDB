// Jet SQL (the dialect of the classic desktop database: [bracketed names], "double-quoted strings", #dates#, & for
// concatenation, Like "A*", IIf/Nz/DateAdd ..., TOP n, SELECT ... INTO, UPDATE with joins, TRANSFORM ... PIVOT) to SQLite.
//
// Loose on purpose ("it's about the vibes"): the common syntax works; exact semantics (text comparisons ignoring case,
// Jet's rounding ...) do not always. Unknown names are left as quoted identifiers: SQLite then says "no such column",
// and the query runner turns those into parameters (see queryStore.ts), as the classic engine does.

import { dateText, parseDateText } from '@vb/run/data/dbValues';
import { localeDateParser } from '@vb/lang/builtins/format';
import type { QueryType } from './queryTypes';

type Kind = 'id' | 'br' | 'str' | 'num' | 'date' | 'op';
interface Tok { k: Kind; v: string }

const fail = (msg: string): Error => new Error(`3075|${msg}`);
const lc = (s: string) => s.toLowerCase();
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
/**
 * Identifiers are quoted with [brackets]: SQLite never reads those as text, while an unknown "double-quoted" name
 * silently becomes a string in builds that allow double-quoted strings (and parameters would then go unnoticed).
 */
const quote = (s: string) => (s.includes(']') ? `\`${s.replace(/`/g, '``')}\`` : `[${s}]`);

// -- tokens ----------------------------------------------------------------------------------------------------------

export function lex(sql: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '"' || c === "'") {
      let s = '';
      i++;
      for (;;) {
        if (i >= n) throw fail('The text has no closing quote.');
        if (sql[i] === c) {
          if (sql[i + 1] === c) { s += c; i += 2; continue; }
          i++;
          break;
        }
        s += sql[i++];
      }
      out.push({ k: 'str', v: s });
      continue;
    }
    if (c === '[') {
      const end = sql.indexOf(']', i);
      if (end < 0) throw fail('A name in [brackets] has no closing bracket.');
      out.push({ k: 'br', v: sql.slice(i + 1, end) });
      i = end + 1;
      continue;
    }
    if (c === '#') {
      const end = sql.indexOf('#', i + 1);
      if (end < 0) throw fail('A #date# has no closing #.');
      out.push({ k: 'date', v: sql.slice(i + 1, end) });
      i = end + 1;
      continue;
    }
    const num = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(sql.slice(i));
    if (num) { out.push({ k: 'num', v: num[0] }); i += num[0].length; continue; }
    const id = /^[A-Za-z_\u00C0-\uFFFF][A-Za-z0-9_\u00C0-\uFFFF]*/.exec(sql.slice(i));
    if (id) { out.push({ k: 'id', v: id[0] }); i += id[0].length; continue; }
    const op = /^(?:<>|<=|>=|!=|[=<>(),.!;&+\-*/\\^:?])/.exec(sql.slice(i));
    if (op) { out.push({ k: 'op', v: op[0] }); i += op[0].length; continue; }
    throw fail(`Unexpected character '${c}'.`);
  }
  return out;
}

const KEYWORDS = new Set([
  'select', 'from', 'where', 'group', 'by', 'having', 'order', 'asc', 'desc', 'as', 'and', 'or', 'not', 'xor', 'null', 'is',
  'in', 'between', 'like', 'on', 'join', 'inner', 'left', 'right', 'outer', 'full', 'cross', 'union', 'all', 'distinct', 'distinctrow',
  'set', 'into', 'values', 'insert', 'update', 'delete', 'case', 'when', 'then', 'else', 'end', 'exists', 'top', 'percent',
  'mod', 'true', 'false', 'transform', 'pivot', 'parameters', 'with', 'any', 'some', 'escape', 'glob', 'limit', 'offset',
]);
const isKw = (t: Tok | undefined, ...words: string[]) => !!t && t.k === 'id' && (words.length ? words.includes(lc(t.v)) : KEYWORDS.has(lc(t.v)));
const isOp = (t: Tok | undefined, ...ops: string[]) => !!t && t.k === 'op' && ops.includes(t.v);

/** The index of the parenthesis that closes the one at `i`. */
function closing(ts: Tok[], i: number): number {
  let depth = 0;
  for (let j = i; j < ts.length; j++) {
    if (isOp(ts[j], '(')) depth++;
    else if (isOp(ts[j], ')') && --depth === 0) return j;
  }
  throw fail('A parenthesis is not closed.');
}

/** Index of the first top-level token at or after `from` for which `test` holds (or ts.length). */
function findTop(ts: Tok[], from: number, test: (t: Tok, i: number) => boolean): number {
  let depth = 0;
  for (let i = from; i < ts.length; i++) {
    const t = ts[i];
    if (isOp(t, '(')) depth++;
    else if (isOp(t, ')')) depth--;
    else if (depth === 0 && test(t, i)) return i;
  }
  return ts.length;
}

/** `ts` split at top-level commas. */
function splitCommas(ts: Tok[]): Tok[][] {
  const out: Tok[][] = [];
  let start = 0;
  for (;;) {
    const i = findTop(ts, start, t => isOp(t, ','));
    out.push(ts.slice(start, i));
    if (i >= ts.length) return out;
    start = i + 1;
  }
}

// -- context ---------------------------------------------------------------------------------------------------------

export interface TranslateContext {
  /** Names (any case) that are parameters, in ?N order; filled by the runner from "no such column" errors. */
  params?: string[];
  /** The Jet SQL of a saved query, by name, so other queries can read from it (inlined as a WITH table). */
  query?: (name: string) => string | undefined;
}

interface State {
  ctx: TranslateContext;
  /** Saved queries referenced so far: name -> translated SELECT (dependencies first). */
  ctes: Map<string, string>;
  /** Queries being translated (a query that reads from itself is refused). */
  stack: string[];
}

/** The SQLite text of a date literal (#1/2/2026#, #2026-01-02 13:45#, #13:45#), as dates are stored. */
function dateLiteral(s: string): string {
  const d = parseDateText(s) ?? localeDateParser('en-US')(s.trim());
  if (!d) throw fail(`'#${s}#' is not a valid date.`);
  return lit(dateText(d));
}

// -- expressions -----------------------------------------------------------------------------------------------------

/** A Like pattern with Jet's wildcards (* ? #) in SQLite's (% _). [a-z] classes have no SQLite equivalent and stay. */
const likePattern = (p: string) => p.replace(/%/g, '\\%').replace(/_/g, '\\_').replace(/\*/g, '%').replace(/\?/g, '_').replace(/#/g, '_');
const likeNeedsEscape = (p: string) => /[%_]/.test(p);

/** Translated pieces (names, calls and parenthesised groups are already whole) joined with blanks. */
const join = (parts: string[]): string => parts.join(' ').replace(/ ,/g, ',');

type Fn = (a: string[]) => string;
const arity = (name: string, args: string[], min: number, max = min) => {
  if (args.length < min || args.length > max) throw fail(`Wrong number of arguments used with function '${name}'.`);
};
const part = (interval: string): string => lc(interval.replace(/^'|'$/g, ''));
const strftimeInt = (f: string) => (a: string[]) => `CAST(strftime('${f}', ${a[0]}) AS INTEGER)`;
/** Keeps a date-only value date-only (dates are stored as 'yyyy-mm-dd', date-times with the time). */
const sameShape = (orig: string, expr: string) => `(CASE WHEN length(${orig}) <= 10 THEN date(${expr}) ELSE datetime(${expr}) END)`;

const DATE_UNITS: Record<string, [string, number]> = {
  yyyy: ['years', 1], q: ['months', 3], m: ['months', 1], y: ['days', 1], d: ['days', 1], w: ['days', 1], ww: ['days', 7],
  h: ['hours', 1], n: ['minutes', 1], s: ['seconds', 1],
};

const FUNCS: Record<string, Fn> = {
  iif: a => { arity('IIf', a, 3); return `(CASE WHEN ${a[0]} THEN ${a[1]} ELSE ${a[2]} END)`; },
  nz: a => { arity('Nz', a, 1, 2); return `IFNULL(${a[0]}, ${a[1] ?? 0})`; },
  isnull: a => { arity('IsNull', a, 1); return `(${a[0]} IS NULL)`; },
  isnumeric: a => `(typeof(${a[0]}) IN ('integer', 'real') OR (trim(${a[0]}) <> '' AND trim(${a[0]}) NOT GLOB '*[^0-9.+-]*'))`,
  switch: a => {
    if (a.length % 2) throw fail("Wrong number of arguments used with function 'Switch'.");
    const whens = [];
    for (let i = 0; i < a.length; i += 2) whens.push(`WHEN ${a[i]} THEN ${a[i + 1]}`);
    return `(CASE ${whens.join(' ')} END)`;
  },
  choose: a => `(CASE ${a[0]} ${a.slice(1).map((v, i) => `WHEN ${i + 1} THEN ${v}`).join(' ')} END)`,
  len: a => `length(${a[0]})`,
  left: a => { arity('Left', a, 2); return `substr(${a[0]}, 1, ${a[1]})`; },
  right: a => { arity('Right', a, 2); return `(CASE WHEN ${a[1]} <= 0 THEN '' ELSE substr(${a[0]}, -(${a[1]})) END)`; },
  mid: a => { arity('Mid', a, 2, 3); return a.length === 3 ? `substr(${a[0]}, ${a[1]}, ${a[2]})` : `substr(${a[0]}, ${a[1]})`; },
  ucase: a => `upper(${a[0]})`, lcase: a => `lower(${a[0]})`,
  trim: a => `trim(${a[0]})`, ltrim: a => `ltrim(${a[0]})`, rtrim: a => `rtrim(${a[0]})`,
  instr: a => {
    arity('InStr', a, 2, 4);
    if (a.length === 2) return `instr(${a[0]}, ${a[1]})`;
    return `(CASE WHEN instr(substr(${a[1]}, ${a[0]}), ${a[2]}) > 0 THEN instr(substr(${a[1]}, ${a[0]}), ${a[2]}) + ${a[0]} - 1 ELSE 0 END)`;
  },
  replace: a => `replace(${a[0]}, ${a[1]}, ${a[2]})`,
  space: a => `printf('%*s', ${a[0]}, '')`,
  string: a => `replace(printf('%*s', ${a[0]}, ''), ' ', substr(${a[1]}, 1, 1))`,
  strreverse: a => a[0],
  val: a => `CAST(${a[0]} AS REAL)`, str: a => `CAST(${a[0]} AS TEXT)`, cstr: a => `CAST(${a[0]} AS TEXT)`,
  cint: a => `CAST(ROUND(${a[0]}) AS INTEGER)`, clng: a => `CAST(ROUND(${a[0]}) AS INTEGER)`, cbyte: a => `CAST(ROUND(${a[0]}) AS INTEGER)`,
  cdbl: a => `CAST(${a[0]} AS REAL)`, csng: a => `CAST(${a[0]} AS REAL)`, ccur: a => `ROUND(${a[0]}, 4)`, cdec: a => `CAST(${a[0]} AS REAL)`,
  cbool: a => `(${a[0]} <> 0)`, cdate: a => a[0], cvar: a => a[0],
  int: a => `(CAST(${a[0]} AS INTEGER) - (${a[0]} < CAST(${a[0]} AS INTEGER)))`,
  fix: a => `CAST(${a[0]} AS INTEGER)`,
  sgn: a => `(CASE WHEN ${a[0]} > 0 THEN 1 WHEN ${a[0]} < 0 THEN -1 ELSE 0 END)`,
  round: a => `ROUND(${a[0]}, ${a[1] ?? 0})`,
  date: a => { arity('Date', a, 0); return "date('now', 'localtime')"; },
  now: a => { arity('Now', a, 0); return "datetime('now', 'localtime')"; },
  time: a => { arity('Time', a, 0); return "time('now', 'localtime')"; },
  year: strftimeInt('%Y'), month: strftimeInt('%m'), day: strftimeInt('%d'),
  hour: strftimeInt('%H'), minute: strftimeInt('%M'), second: strftimeInt('%S'),
  weekday: a => `(CAST(strftime('%w', ${a[0]}) AS INTEGER) + 1)`,
  datevalue: a => `date(${a[0]})`, timevalue: a => `time(${a[0]})`,
  dateserial: a => { arity('DateSerial', a, 3); return `date(printf('%04d-01-01', ${a[0]}), '+' || (${a[1]} - 1) || ' months', '+' || (${a[2]} - 1) || ' days')`; },
  timeserial: a => { arity('TimeSerial', a, 3); return `time('00:00:00', '+' || (${a[0]}) || ' hours', '+' || (${a[1]}) || ' minutes', '+' || (${a[2]}) || ' seconds')`; },
  dateadd: a => {
    arity('DateAdd', a, 3);
    const u = DATE_UNITS[part(a[0])];
    if (!u) throw fail(`DateAdd: unknown interval ${a[0]}.`);
    const amount = u[1] === 1 ? `(${a[1]})` : `(${a[1]}) * ${u[1]}`;
    return sameShape(a[2], `${a[2]}, printf('%+d ${u[0]}', ${amount})`);
  },
  datediff: a => {
    arity('DateDiff', a, 3, 5);
    const p = part(a[0]), d1 = a[1], d2 = a[2];
    const y = (d: string) => `CAST(strftime('%Y', ${d}) AS INTEGER)`, m = (d: string) => `CAST(strftime('%m', ${d}) AS INTEGER)`;
    const days = `CAST(julianday(date(${d2})) - julianday(date(${d1})) AS INTEGER)`;
    switch (p) {
      case 'yyyy': return `(${y(d2)} - ${y(d1)})`;
      case 'q': return `((${y(d2)} * 12 + ${m(d2)} - 1) / 3 - (${y(d1)} * 12 + ${m(d1)} - 1) / 3)`;
      case 'm': return `((${y(d2)} - ${y(d1)}) * 12 + ${m(d2)} - ${m(d1)})`;
      case 'd': case 'y': case 'w': return days;
      case 'ww': return `(${days} / 7)`;
      case 'h': return `CAST(round((julianday(${d2}) - julianday(${d1})) * 24, 6) AS INTEGER)`;
      case 'n': return `CAST(round((julianday(${d2}) - julianday(${d1})) * 1440, 4) AS INTEGER)`;
      case 's': return `CAST(round((julianday(${d2}) - julianday(${d1})) * 86400, 2) AS INTEGER)`;
      default: throw fail(`DateDiff: unknown interval ${a[0]}.`);
    }
  },
  datepart: a => {
    const p = part(a[0]);
    const f: Record<string, string> = { yyyy: '%Y', m: '%m', d: '%d', y: '%j', h: '%H', n: '%M', s: '%S', ww: '%W' };
    if (p === 'w') return FUNCS.weekday([a[1]]);
    if (p === 'q') return `((CAST(strftime('%m', ${a[1]}) AS INTEGER) + 2) / 3)`;
    if (!f[p]) throw fail(`DatePart: unknown interval ${a[0]}.`);
    return `CAST(strftime('${f[p]}', ${a[1]}) AS INTEGER)`;
  },
  format: a => formatSql(a),
  // aggregates that SQLite spells differently or lacks
  first: a => `min(${a[0]})`, last: a => `max(${a[0]})`,
  var: a => `((SUM((${a[0]}) * (${a[0]})) - SUM(${a[0]}) * SUM(${a[0]}) / COUNT(${a[0]})) / (COUNT(${a[0]}) - 1))`,
  varp: a => `((SUM((${a[0]}) * (${a[0]})) - SUM(${a[0]}) * SUM(${a[0]}) / COUNT(${a[0]})) / COUNT(${a[0]}))`,
};

/** Format(x, "...") for the common formats; others give the value as text. */
function formatSql(a: string[]): string {
  const x = a[0];
  if (a.length < 2) return `CAST(${x} AS TEXT)`;
  const f = /^'(.*)'$/.exec(a[1])?.[1]?.replace(/''/g, "'");
  if (f === undefined) return `CAST(${x} AS TEXT)`;
  const named: Record<string, string> = {
    'currency': `printf('$%,.2f', ${x})`, 'fixed': `printf('%.2f', ${x})`, 'standard': `printf('%,.2f', ${x})`,
    'percent': `printf('%.2f%%', (${x}) * 100)`, 'general number': `CAST(${x} AS TEXT)`, 'yes/no': `(CASE WHEN ${x} THEN 'Yes' ELSE 'No' END)`,
    'short date': `strftime('%m/%d/%Y', ${x})`, 'medium date': `strftime('%d-%m-%Y', ${x})`, 'long date': `strftime('%Y-%m-%d', ${x})`,
    'short time': `strftime('%H:%M', ${x})`, 'long time': `strftime('%H:%M:%S', ${x})`,
  };
  if (named[lc(f)]) return named[lc(f)];
  if (/[ymdhns]/i.test(f) && !/[#0]/.test(f)) {
    // a date pattern: the parts strftime knows
    const map: [RegExp, string][] = [[/yyyy/gi, '%Y'], [/yy/gi, '%y'], [/mm(?=\W*ss)|nn/gi, '%M'], [/mm/g, '%m'], [/dd/gi, '%d'], [/hh/gi, '%H'], [/ss/gi, '%S']];
    let s = f;
    for (const [re, to] of map) s = s.replace(re, to);
    return `strftime(${lit(s)}, ${x})`;
  }
  const dec = /^[#,]*0?(?:\.(0+))?$/.exec(f.replace(/,/g, ''));
  if (dec) return `printf('${f.includes(',') ? '%,' : '%'}.${dec[1]?.length ?? 0}f', ${x})`;
  return `CAST(${x} AS TEXT)`;
}

class Translator {
  constructor(private readonly st: State) {}

  /** A name made of parts ([A].[B], A!B, A.*) starting at `i`: the parts and where it ends. */
  private name(ts: Tok[], i: number): { parts: string[]; end: number } {
    const parts = [ts[i].v];
    let j = i + 1;
    while (isOp(ts[j], '.', '!') && (ts[j + 1]?.k === 'id' || ts[j + 1]?.k === 'br' || isOp(ts[j + 1], '*'))) {
      parts.push(ts[j + 1].v);
      j += 2;
    }
    return { parts, end: j };
  }

  private nameSql(parts: string[]): string {
    const full = parts.join('.');
    const params = this.st.ctx.params ?? [];
    const pi = params.findIndex(p => lc(p) === lc(full) || lc(p) === lc(parts.join('!')));
    if (pi >= 0) return `?${pi + 1}`;
    this.noteQuery(parts[0]);
    return parts.map(p => (p === '*' ? '*' : quote(p))).join('.');
  }

  /** A saved query named like this becomes a WITH table of the statement. */
  private noteQuery(name: string): void {
    const jet = this.st.ctx.query?.(name);
    if (jet === undefined || this.st.ctes.has(lc(name))) return;
    if (this.st.stack.includes(lc(name))) throw fail(`The query '${name}' reads from itself.`);
    this.st.stack.push(lc(name));
    const sub = new Translator(this.st).statement(lex(jet));
    this.st.stack.pop();
    if (sub.kind !== 'select' && sub.kind !== 'union') throw fail(`The query '${name}' is not a select query.`);
    this.st.ctes.set(lc(name), `${quote(name)} AS (${sub.sql})`);
  }

  /** Expression tokens to SQLite text. */
  expr(ts: Tok[]): string {
    const out: string[] = [];
    // Jet compares text without regard to case: a string literal in a comparison, BETWEEN or IN list gets COLLATE NOCASE
    // (numbers and columns are left alone, so indexes on them keep working); ORDER BY / GROUP BY items get it too
    const NOCASE = 'COLLATE NOCASE';
    const cmp = (t: Tok | undefined) => isOp(t, '=', '<>', '!=', '<', '>', '<=', '>=');
    let between = 0;   // 1 after BETWEEN, 2 after its AND
    let clause = false, itemStart = -1;
    const endItem = (): void => {
      if (clause && itemStart >= 0 && itemStart < out.length) {
        let e = out.length;
        if (/^(ASC|DESC)$/i.test(out[e - 1])) e--;
        const body = out.slice(itemStart, e);
        if (body.length && !(body.length === 1 && /^\d+$/.test(body[0]))) out.splice(e, 0, NOCASE);
      }
      itemStart = -1;
    };
    for (let i = 0; i < ts.length; i++) {
      const t = ts[i], next = ts[i + 1], prev = ts[i - 1];
      if (clause && (isOp(t, ',') || isKw(t, 'having', 'union', 'limit', 'offset'))) {
        endItem();
        if (!isOp(t, ',')) clause = false;
        out.push(isOp(t, ',') ? ',' : t.v.toUpperCase());
        if (isOp(t, ',')) itemStart = out.length;
        continue;
      }
      if (isKw(t, 'order', 'group') && isKw(next, 'by')) {
        endItem();
        out.push(t.v.toUpperCase(), 'BY');
        i++;
        clause = true;
        itemStart = out.length;
        continue;
      }
      if (t.k === 'str') {
        const text = cmp(prev) || cmp(next) || (between === 1 && isKw(prev, 'between')) || (between === 2 && isKw(prev, 'and'));
        out.push(lit(t.v) + (text ? ` ${NOCASE}` : ''));
        continue;
      }
      if (isKw(t, 'between')) between = 1;
      else if (isKw(t, 'and') && between === 1) between = 2;
      else if (isKw(t, 'and') || isKw(t, 'or')) between = 0;
      if (isKw(t, 'in') && isOp(next, '(')) {
        const inner = ts.slice(i + 2, closing(ts, i + 1));
        if (inner.some(x => x.k === 'str')) {
          const notAt = isKw(prev, 'not') && out[out.length - 1] === 'NOT';
          if (notAt) out.splice(out.length - 1, 0, NOCASE); else out.push(NOCASE);
        }
      }
      if (t.k === 'num') { out.push(t.v); continue; }
      if (t.k === 'date') { out.push(dateLiteral(t.v)); continue; }
      if (t.k === 'op') {
        if (t.v === '(') {
          const end = closing(ts, i);
          const inner = ts.slice(i + 1, end);
          out.push(isKw(inner[0], 'select') ? `(${this.select(inner).sql})` : `(${this.expr(inner)})`);
          i = end;
          continue;
        }
        if (t.v === '&') { out.push('||'); continue; }
        if (t.v === '!=') { out.push('<>'); continue; }
        if (t.v === '\\') { out.push('/'); continue; }
        if (t.v === ';') continue;
        if (t.v === '^') throw fail("The ^ operator is not supported; multiply instead.");
        out.push(t.v);
        continue;
      }
      // LEFT and RIGHT are also functions (LEFT JOIN is never followed by a parenthesis)
      if (t.k === 'id' && isOp(next, '(') && (!KEYWORDS.has(lc(t.v)) || isKw(t, 'left', 'right'))) {
        const end = closing(ts, i + 1);
        out.push(this.call(t.v, ts.slice(i + 2, end)));
        i = end;
        continue;
      }
      if (t.k === 'id' && KEYWORDS.has(lc(t.v))) {
        const k = lc(t.v);
        if (k === 'true') out.push('1');
        else if (k === 'false') out.push('0');
        else if (k === 'mod') out.push('%');
        else if (k === 'distinctrow') out.push('DISTINCT');
        else if (k === 'like') {
          const { sql, end } = this.likeOperand(ts, i + 1);
          out.push(sql);
          i = end - 1;
        } else out.push(t.v.toUpperCase());
        continue;
      }
      const nm = this.name(ts, i);
      out.push(this.nameSql(nm.parts));
      i = nm.end - 1;
    }
    endItem();
    return join(out);
  }

  /** LIKE and its pattern from `i` on (Jet wildcards to SQLite's). */
  private likeOperand(ts: Tok[], i: number): { sql: string; end: number } {
    const t = ts[i];
    if (t?.k === 'str') {
      const esc = likeNeedsEscape(t.v) ? " ESCAPE '\\'" : '';
      return { sql: `LIKE ${lit(likePattern(t.v))}${esc}`, end: i + 1 };
    }
    // a pattern computed at run time ([Enter name] & "*"): its operand chain is converted when the query runs
    let end = i;
    for (;;) {
      if (isOp(ts[end], '(')) end = closing(ts, end) + 1;
      else if (ts[end]?.k === 'id' && isOp(ts[end + 1], '(')) end = closing(ts, end + 1) + 1;
      else if (ts[end]?.k === 'id' || ts[end]?.k === 'br') end = this.name(ts, end).end;
      else end++;
      if (!isOp(ts[end], '&', '+')) break;
      end++;
    }
    const operand = this.expr(ts.slice(i, end));
    return { sql: `LIKE replace(replace(${operand}, '*', '%'), '?', '_')`, end };
  }

  private call(name: string, argTs: Tok[]): string {
    const args = argTs.length ? splitCommas(argTs).map(a => (a.length === 1 && isOp(a[0], '*') ? '*' : this.expr(a))) : [];
    const fn = FUNCS[lc(name)];
    if (fn) return fn(args);
    if (lc(name) === 'stdev' || lc(name) === 'stdevp') throw fail(`The function '${name}' is not supported yet.`);
    return `${name}(${args.join(', ')})`;
  }

  // -- statements ----------------------------------------------------------------------------------------------------

  statement(ts: Tok[]): Translation {
    while (ts.length && isOp(ts[ts.length - 1], ';')) ts = ts.slice(0, -1);
    if (isKw(ts[0], 'parameters')) {
      const end = findTop(ts, 1, t => isOp(t, ';'));
      const declared = splitCommas(ts.slice(1, end)).map(d => this.name(d, 0).parts.join('.'));
      const r = this.statement(ts.slice(end + 1));
      r.declared = declared;
      return r;
    }
    const first = lc(ts[0]?.v ?? '');
    if (isOp(ts[0], '(') || first === 'select') return this.select(ts);
    if (first === 'transform') return this.crosstab(ts);
    if (first === 'insert') return this.insert(ts);
    if (first === 'update') return this.update(ts);
    if (first === 'delete') return this.del(ts);
    throw fail('Invalid SQL statement; expected DELETE, INSERT, PARAMETERS, SELECT, TRANSFORM or UPDATE.');
  }

  /** SELECT (with TOP, INTO, UNION). */
  select(ts: Tok[]): Translation {
    // UNION members (a member may be in parentheses, which SQLite does not allow)
    const u = findTop(ts, 0, t => isKw(t, 'union'));
    if (u < ts.length) {
      const all = isKw(ts[u + 1], 'all');
      const left = this.select(unwrap(ts.slice(0, u)));
      let rightTs = ts.slice(u + (all ? 2 : 1));
      let tail = '';
      // "(SELECT ...) ORDER BY 1": the ORDER BY belongs to the whole union
      if (isOp(rightTs[0], '(') && closing(rightTs, 0) < rightTs.length - 1) {
        const end = closing(rightTs, 0);
        tail = ` ${this.expr(rightTs.slice(end + 1))}`;
        rightTs = rightTs.slice(0, end + 1);
      }
      const right = this.select(unwrap(rightTs));
      return { kind: 'union', sql: `${left.sql} UNION${all ? ' ALL' : ''} ${right.sql}${tail}` };
    }
    ts = unwrap(ts);
    if (!isKw(ts[0], 'select')) throw fail('Expected SELECT.');
    let i = 1, distinct = '';
    if (isKw(ts[i], 'distinct', 'distinctrow')) { distinct = 'DISTINCT '; i++; } else if (isKw(ts[i], 'all')) i++;
    let top: { n: string; percent: boolean } | null = null;
    if (isKw(ts[i], 'top')) {
      if (ts[i + 1]?.k !== 'num') throw fail('TOP needs a number.');
      top = { n: ts[i + 1].v, percent: isKw(ts[i + 2], 'percent') };
      i += top.percent ? 3 : 2;
    }
    const into = findTop(ts, i, t => isKw(t, 'into'));
    const from = findTop(ts, i, t => isKw(t, 'from'));
    const list = ts.slice(i, Math.min(into, from));
    let target: string | null = null;
    if (into < from) {
      if (ts[into + 1]?.k !== 'id' && ts[into + 1]?.k !== 'br') throw fail('INTO needs a table name.');
      target = this.name(ts, into + 1).parts.join('.');
    }
    const rest = ts.slice(from);
    const order = findTop(rest, 0, (t, k) => isKw(t, 'order') && isKw(rest[k + 1], 'by'));
    let sql = `SELECT ${distinct}${this.expr(list)}${rest.length ? ` ${this.expr(rest)}` : ''}`;
    if (top && !top.percent) sql += ` LIMIT ${top.n}`;
    if (top?.percent) {
      const base = `SELECT ${distinct}${this.expr(list)} ${this.expr(rest.slice(0, order))}`;
      sql += ` LIMIT (SELECT CAST((COUNT(*) * ${top.n} + 99) / 100 AS INTEGER) FROM (${base}))`;
    }
    if (target) return { kind: 'maketable', sql, target };
    return { kind: 'select', sql };
  }

  private insert(ts: Tok[]): Translation {
    if (!isKw(ts[1], 'into')) throw fail('Expected INTO after INSERT.');
    const nm = this.name(ts, 2);
    let i = nm.end;
    let cols = '';
    if (isOp(ts[i], '(')) {
      const end = closing(ts, i);
      cols = ` (${splitCommas(ts.slice(i + 1, end)).map(c => quote(this.name(c, 0).parts.at(-1)!)).join(', ')})`;
      i = end + 1;
    }
    const target = nm.parts.join('.');
    const body = isKw(ts[i], 'values') ? this.expr(ts.slice(i)) : this.select(ts.slice(i)).sql;
    return { kind: 'append', sql: `INSERT INTO ${quote(target)}${cols} ${body}`, target };
  }

  private update(ts: Tok[]): Translation {
    const set = findTop(ts, 1, t => isKw(t, 'set'));
    if (set >= ts.length) throw fail('Expected SET in the UPDATE statement.');
    const source = ts.slice(1, set);
    const where = findTop(ts, set, t => isKw(t, 'where'));
    const assigns = splitCommas(ts.slice(set + 1, where)).map(a => {
      const eq = findTop(a, 0, t => isOp(t, '='));
      const lhs = this.name(a, 0).parts;
      return { table: lhs.length > 1 ? lhs[0] : null, col: lhs.at(-1)!, value: a.slice(eq + 1) };
    });
    const cond = where < ts.length ? ts.slice(where + 1) : [];
    const tables = sourceTables(source);
    const simple = tables.length === 1 && findTop(source, 0, t => isKw(t, 'join')) >= source.length;
    const target = assigns.find(a => a.table)?.table ?? tables[0]?.alias;
    if (!target) throw fail('UPDATE needs a table.');
    const setSql = assigns.map(a => `${quote(a.col)} = ${this.expr(a.value)}`).join(', ');
    if (simple) {
      const t = tables[0];
      return { kind: 'update', sql: `UPDATE ${quote(t.table)}${t.alias !== t.table ? ` AS ${quote(t.alias)}` : ''} SET ${setSql}${cond.length ? ` WHERE ${this.expr(cond)}` : ''}`, target: t.table };
    }
    // with joins: the target row is the joined one with the same rowid (SQLite's UPDATE ... FROM)
    const tt = tables.find(t => lc(t.alias) === lc(target)) ?? tables[0];
    const w = `${quote(tt.alias)}.rowid = [vdb_target].rowid${cond.length ? ` AND (${this.expr(cond)})` : ''}`;
    return { kind: 'update', sql: `UPDATE ${quote(tt.table)} AS [vdb_target] SET ${setSql} FROM ${this.expr(source)} WHERE ${w}`, target: tt.table };
  }

  private del(ts: Tok[]): Translation {
    const from = findTop(ts, 1, t => isKw(t, 'from'));
    if (from >= ts.length) throw fail('Expected FROM in the DELETE statement.');
    const what = ts.slice(1, from);
    const where = findTop(ts, from, t => isKw(t, 'where'));
    const source = ts.slice(from + 1, where);
    const cond = where < ts.length ? ts.slice(where + 1) : [];
    const tables = sourceTables(source);
    const named = what.length && (what[0].k === 'id' || what[0].k === 'br') ? this.name(what, 0).parts : [];
    const alias = named.length > 1 ? named[0] : tables[0]?.alias;
    const t = tables.find(x => lc(x.alias) === lc(alias ?? '')) ?? tables[0];
    if (!t) throw fail('DELETE needs a table.');
    const simple = tables.length === 1 && findTop(source, 0, x => isKw(x, 'join')) >= source.length;
    if (simple) return { kind: 'delete', sql: `DELETE FROM ${quote(t.table)}${t.alias !== t.table ? ` AS ${quote(t.alias)}` : ''}${cond.length ? ` WHERE ${this.expr(cond)}` : ''}`, target: t.table };
    return {
      kind: 'delete', target: t.table,
      sql: `DELETE FROM ${quote(t.table)} WHERE rowid IN (SELECT ${quote(t.alias)}.rowid FROM ${this.expr(source)}${cond.length ? ` WHERE ${this.expr(cond)}` : ''})`,
    };
  }

  /** TRANSFORM agg SELECT ... GROUP BY ... PIVOT expr [IN (...)]: the column values are only known when it runs. */
  private crosstab(ts: Tok[]): Translation {
    const sel = findTop(ts, 1, t => isKw(t, 'select'));
    const pivot = findTop(ts, sel, t => isKw(t, 'pivot'));
    if (sel >= ts.length || pivot >= ts.length) throw fail('A crosstab query needs TRANSFORM ... SELECT ... PIVOT ...');
    const agg = ts.slice(1, sel);
    if (agg[0]?.k !== 'id' || !isOp(agg[1], '(')) throw fail('TRANSFORM needs an aggregate function, such as Sum([Amount]).');
    const aggEnd = closing(agg, 1);
    const aggName = agg[0].v;
    const aggArg = agg.slice(2, aggEnd);
    const pivotTs = ts.slice(pivot + 1);
    const inAt = findTop(pivotTs, 0, t => isKw(t, 'in'));
    const pexpr = this.expr(pivotTs.slice(0, inAt));
    const fixed = inAt < pivotTs.length ? splitCommas(unwrap(pivotTs.slice(inAt + 1))).map(v => this.expr(v)) : null;
    const selTs = ts.slice(sel, pivot);
    const from = findTop(selTs, 0, t => isKw(t, 'from'));
    const group = findTop(selTs, from, (t, k) => isKw(t, 'group') && isKw(selTs[k + 1], 'by'));
    const order = findTop(selTs, from, (t, k) => isKw(t, 'order') && isKw(selTs[k + 1], 'by'));
    const rows = this.expr(selTs.slice(1, from));
    const source = this.expr(selTs.slice(from, Math.min(group, order)));
    const tail = this.expr(selTs.slice(Math.min(group, order)));
    const arg = aggArg.length === 1 && isOp(aggArg[0], '*') ? '1' : this.expr(aggArg);
    const build = (values: string[]): string => {
      const cols = values.map(v => {
        const test = v === 'NULL' ? `(${pexpr}) IS NULL` : `(${pexpr}) = ${v}`;
        const label = v === 'NULL' ? '<>' : v.replace(/^'(.*)'$/s, '$1').replace(/''/g, "'");
        return `${this.call(aggName, [{ k: 'id', v: 'vdb_case' }])
          .replace('[vdb_case]', `CASE WHEN ${test} THEN ${arg} END`)} AS ${quote(label)}`;
      });
      return `SELECT ${[rows, ...cols].filter(Boolean).join(', ')} ${source}${tail ? ` ${tail}` : ''}`;
    };
    return {
      kind: 'crosstab', sql: '',
      crosstab: { valuesSql: fixed ? null : `SELECT DISTINCT ${pexpr} ${source} ORDER BY 1`, fixed, build },
    };
  }
}

/** The tables (and aliases) of a FROM part: names right after FROM/JOIN/","/"(" , with an optional AS alias. */
function sourceTables(ts: Tok[]): { table: string; alias: string }[] {
  const out: { table: string; alias: string }[] = [];
  for (let i = 0; i < ts.length; i++) {
    const prev = ts[i - 1];
    const starts = i === 0 || isKw(prev, 'join', 'from') || isOp(prev, ',', '(');
    if (!starts || (ts[i].k !== 'id' && ts[i].k !== 'br') || isKw(ts[i])) continue;
    const table = ts[i].v;
    let alias = table;
    if (isKw(ts[i + 1], 'as') && ts[i + 2]) alias = ts[i + 2].v;
    else if ((ts[i + 1]?.k === 'id' && !isKw(ts[i + 1])) || ts[i + 1]?.k === 'br') alias = ts[i + 1].v;
    out.push({ table, alias });
  }
  return out;
}

/** One column of a SELECT list, as far as its origin can be told without running anything. */
export interface SelectColumn {
  /** The AS alias (none: the column keeps the field's own name and caption). */
  alias?: string;
  /** A plain field (possibly inside Sum/Min/Max/Avg/First/Last/Nz), with its table or alias when written. */
  table?: string;
  field?: string;
  /** CCur(...) at the top: shows as Currency whatever is inside. */
  currency?: boolean;
  /** `*` or `Table.*`: the columns it stands for are not listed. */
  star?: boolean;
}

export interface SelectInfo {
  columns: SelectColumn[];
  tables: { table: string; alias: string }[];
  /** A crosstab's TRANSFORM aggregate (it makes every column after the row headings). */
  value?: SelectColumn;
}

const PASS_THROUGH = new Set(['sum', 'min', 'max', 'avg', 'first', 'last', 'nz']);

/** The origin of one select-list expression: a field, a CCur(...) or nothing in particular. */
function columnOf(item: Tok[]): SelectColumn {
  const out: SelectColumn = {};
  let ts = item;
  const asAt = findTop(ts, 0, t => isKw(t, 'as'));
  if (asAt < ts.length && ts[asAt + 1]) { out.alias = ts[asAt + 1].v; ts = ts.slice(0, asAt); }
  // Fn( ... ) wrappers: CCur makes Currency, aggregates pass the field through
  for (;;) {
    if (ts[0]?.k === 'id' && isOp(ts[1], '(') && closing(ts, 1) === ts.length - 1) {
      const fn = lc(ts[0].v);
      if (fn === 'ccur') { out.currency = true; ts = ts.slice(2, -1); continue; }
      if (PASS_THROUGH.has(fn)) {
        ts = ts.slice(2, -1);
        if (fn === 'nz') ts = splitCommas(ts)[0] ?? ts;
        continue;
      }
    } else if (isOp(ts[0], '(') && closing(ts, 0) === ts.length - 1) {
      ts = ts.slice(1, -1);
      continue;
    }
    break;
  }
  // a name: A, [A], A.B, A!B, A.*
  const parts: string[] = [];
  for (let i = 0; i < ts.length; i++) {
    const t = ts[i];
    const isName = (t.k === 'id' && !KEYWORDS.has(lc(t.v))) || t.k === 'br' || isOp(t, '*');
    if (i % 2 === 0 && isName) parts.push(t.v);
    else if (i % 2 === 1 && isOp(t, '.', '!')) continue;
    else return out;
  }
  if (!parts.length || ts.length % 2 === 0) return out;
  const last = parts[parts.length - 1];
  if (parts.length > 1) out.table = parts[parts.length - 2];
  if (last === '*') out.star = true; else out.field = last;
  return out;
}

/** The select list and tables of a select, crosstab or union (its first member) query; null when it is not one or can't be read. */
export function selectInfo(jet: string): SelectInfo | null {
  try {
    let ts = lex(jet);
    while (ts.length && isOp(ts[ts.length - 1], ';')) ts = ts.slice(0, -1);
    if (isKw(ts[0], 'parameters')) ts = ts.slice(findTop(ts, 1, t => isOp(t, ';')) + 1);
    let value: SelectColumn | undefined;
    if (lc(ts[0]?.v ?? '') === 'transform') {
      const sel = findTop(ts, 1, t => isKw(t, 'select'));
      const pivot = findTop(ts, sel, t => isKw(t, 'pivot'));
      value = columnOf(ts.slice(1, sel));
      ts = ts.slice(sel, pivot);
    }
    const u = findTop(ts, 0, t => isKw(t, 'union'));
    if (u < ts.length) ts = ts.slice(0, u);
    ts = unwrap(ts);
    if (!isKw(ts[0], 'select')) return null;
    let i = 1;
    if (isKw(ts[i], 'distinct', 'distinctrow', 'all')) i++;
    if (isKw(ts[i], 'top')) i += isKw(ts[i + 2], 'percent') ? 3 : 2;
    const into = findTop(ts, i, t => isKw(t, 'into'));
    const from = findTop(ts, i, t => isKw(t, 'from'));
    const list = ts.slice(i, Math.min(into, from));
    const rest = ts.slice(from + 1);
    const end = findTop(rest, 0, t => isKw(t, 'where', 'group', 'order', 'having'));
    return { columns: splitCommas(list).map(columnOf), tables: sourceTables(rest.slice(0, end)), value };
  } catch {
    return null;
  }
}

/** Tokens without one pair of enclosing parentheses ("(SELECT ...)" as a UNION member). */
function unwrap(ts: Tok[]): Tok[] {
  if (isOp(ts[0], '(') && closing(ts, 0) === ts.length - 1) return unwrap(ts.slice(1, -1));
  return ts;
}

export interface CrosstabPlan {
  /** The query that lists the column headings (null when the PIVOT has an IN list). */
  valuesSql: string | null;
  /** IN (...) values as SQL literals. */
  fixed: string[] | null;
  /** The final SELECT for the column values (SQL literals: 'East', 3, NULL). */
  build(values: string[]): string;
}

export interface Translation {
  kind: QueryType;
  /** The SQLite statement ('' for a crosstab: see `crosstab`). */
  sql: string;
  /** Make-Table, Append, Update, Delete: the table written to. */
  target?: string;
  /** PARAMETERS names, in their declared order. */
  declared?: string[];
  crosstab?: CrosstabPlan;
}

/** Jet SQL to SQLite. Throws "3075|message" for SQL it cannot read. */
export function translate(jet: string, ctx: TranslateContext = {}): Translation {
  const st: State = { ctx, ctes: new Map(), stack: [] };
  const r = new Translator(st).statement(lex(jet));
  if (!st.ctes.size) return r;
  const withSql = `WITH ${[...st.ctes.values()].join(', ')} `;
  if (r.crosstab) {
    const plan = r.crosstab;
    return { ...r, crosstab: { ...plan, valuesSql: plan.valuesSql && withSql + plan.valuesSql, build: v => withSql + plan.build(v) } };
  }
  // CREATE TABLE ... AS and INSERT take the WITH inside their SELECT; the others in front
  return { ...r, sql: withSql + r.sql };
}

/** A Jet expression (a validation rule) as SQLite text. Throws "3075|message" when it cannot be read. */
export function translateExpression(jet: string): string {
  return new Translator({ ctx: {}, ctes: new Map(), stack: [] }).expr(lex(jet));
}

/** The type of query a Jet statement is (without translating it). */
export function queryTypeOf(jet: string): QueryType {
  let ts: Tok[];
  try { ts = lex(jet); } catch { return 'select'; }
  if (isKw(ts[0], 'parameters')) ts = ts.slice(findTop(ts, 1, t => isOp(t, ';')) + 1);
  const first = lc(ts[0]?.v ?? '');
  if (first === 'transform') return 'crosstab';
  if (first === 'insert') return 'append';
  if (first === 'update') return 'update';
  if (first === 'delete') return 'delete';
  if (findTop(ts, 0, t => isKw(t, 'union')) < ts.length) return 'union';
  const from = findTop(ts, 0, t => isKw(t, 'from'));
  return findTop(ts, 0, t => isKw(t, 'into')) < from ? 'maketable' : 'select';
}

/** `jet` with every reference to table (or query) `from` renamed to `to` (stored queries after a rename). */
export function renameInJet(jet: string, from: string, to: string): string {
  let ts: Tok[];
  try { ts = lex(jet); } catch { return jet; }
  const parts: string[] = [];
  let changed = false;
  const nameText = (s: string) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(s) ? s : `[${s}]`);
  for (let i = 0; i < ts.length; i++) {
    const t = ts[i];
    const isName = (t.k === 'id' && !isKw(t)) || t.k === 'br';
    const qualified = isOp(ts[i + 1], '.', '!');
    const afterDot = isOp(ts[i - 1], '.', '!');
    const inFrom = isKw(ts[i - 1], 'from', 'join', 'into', 'update') || isOp(ts[i - 1], ',', '(');
    if (isName && !afterDot && lc(t.v) === lc(from) && (qualified || inFrom)) { parts.push(nameText(to)); changed = true; continue; }
    parts.push(t.k === 'str' ? `"${t.v.replace(/"/g, '""')}"` : t.k === 'br' ? `[${t.v}]` : t.k === 'date' ? `#${t.v}#` : t.v);
  }
  if (!changed) return jet;
  return parts.join(' ').replace(/ ?([.!]) ?/g, '$1').replace(/\( /g, '(').replace(/ \)/g, ')').replace(/ ,/g, ',').replace(/ ;/g, ';');
}

function jetText(parts: string[]): string {
  return parts.join(' ').replace(/ ?([.!]) ?/g, '$1').replace(/\( /g, '(').replace(/ \)/g, ')').replace(/ ,/g, ',').replace(/ ;/g, ';');
}

/**
 * `jet` with field `from` of table `table` renamed to `to` (stored queries after a field rename in Table Design). Only
 * queries that read `table` change: `Table.Field` and `Alias.Field` always, a bare `Field` (it may belong to a joined
 * table too, which a name check cannot tell). `AS Alias` names stay.
 */
export function renameFieldInJet(jet: string, table: string, from: string, to: string): string {
  let ts: Tok[];
  try { ts = lex(jet); } catch { return jet; }
  const isName = (t: Tok | undefined): t is Tok => !!t && ((t.k === 'id' && !isKw(t)) || t.k === 'br');
  const isTableRef = (i: number) => isName(ts[i]) && lc(ts[i].v) === lc(table) && !isOp(ts[i - 1], '.', '!')
    && (isKw(ts[i - 1], 'from', 'join', 'into', 'update') || isOp(ts[i - 1], ',', '('));
  const qualifiers = new Set<string>();
  let reads = false;
  for (let i = 0; i < ts.length; i++) {
    if (!isTableRef(i)) continue;
    reads = true;
    qualifiers.add(lc(table));
    const a = isKw(ts[i + 1], 'as') ? ts[i + 2] : ts[i + 1];
    if (isName(a)) qualifiers.add(lc(a.v));
  }
  if (!reads) return jet;
  const nameText = (s: string) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(s) ? s : `[${s}]`);
  const parts: string[] = [];
  let changed = false;
  for (let i = 0; i < ts.length; i++) {
    const t = ts[i];
    let hit = false;
    if (isName(t) && lc(t.v) === lc(from)) {
      if (isOp(ts[i - 1], '.', '!')) hit = isName(ts[i - 2]) && qualifiers.has(lc(ts[i - 2].v));
      else hit = !isOp(ts[i + 1], '.', '!') && !isKw(ts[i - 1], 'as', 'from', 'join', 'into', 'update');
    }
    if (hit) { parts.push(nameText(to)); changed = true; continue; }
    parts.push(t.k === 'str' ? `"${t.v.replace(/"/g, '""')}"` : t.k === 'br' ? `[${t.v}]` : t.k === 'date' ? `#${t.v}#` : t.v);
  }
  return changed ? jetText(parts) : jet;
}

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** An expression, Filter or OrderBy text with field `from` named `to`: `[from]` and a bare `from` outside string literals. */
export function renameFieldInExpr(expr: string, from: string, to: string): string {
  const nameText = /^[A-Za-z_][A-Za-z0-9_]*$/.test(to) ? to : `[${to}]`;
  const bare = new RegExp(`(?<![\\w.!\\]\\[])${escRe(from)}(?![\\w(\\[])`, 'gi');
  const br = new RegExp(`\\[${escRe(from)}\\]`, 'gi');
  return expr.split(/("(?:[^"]|"")*"|'(?:[^']|'')*')/).map((seg, i) => (i % 2 ? seg : seg.replace(br, () => `[${to}]`).replace(bare, () => nameText))).join('');
}
