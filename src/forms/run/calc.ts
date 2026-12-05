// Calculated controls: a ControlSource '=expr' is evaluated by the VBA interpreter. Each expression becomes a hidden
// Public Function appended to the form's module (`[Name]` and bare field / control names become `Me![Name]`), so it
// sees the current record, the other controls and every function code can call. Domain aggregates over the form's
// records (Sum, Count, Avg, Min, Max — in footers) are worked out in SQL first and read back through `Me.vdbAgg(n)`.

import { findSyntaxErrors } from '@vb/lang/parser';
import { translate } from '../../query/jetSql';

const AGG = /\b(Sum|Count|Avg|Min|Max)\s*\(/gi;

export interface Aggregate { fn: string; inner: string }

export interface CalcPlan {
  /** The VBA expression (aggregates replaced by Me.vdbAgg(i)). */
  vba: string;
  aggregates: Aggregate[];
}

/** The index of the parenthesis that closes the one at `open`, skipping strings; -1 when unbalanced. */
function closing(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (c === '"') { i = s.indexOf('"', i + 1); if (i < 0) return -1; continue; }
    if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
  }
  return -1;
}

/**
 * Turns an expression of the property sheet into VBA: `[X]` → `Me![X]`; a bare name that is a field or control → `Me![X]`;
 * aggregates out. `names` are the form's field and control names (any case).
 */
export function planCalc(expr: string, names: Iterable<string>, aggregateBase: number): CalcPlan {
  const known = new Set([...names].map(n => n.toLowerCase()));
  const aggregates: Aggregate[] = [];
  let src = expr;
  // aggregates first (innermost text stays Jet SQL)
  for (let guard = 0; guard < 50; guard++) {
    AGG.lastIndex = 0;
    const m = AGG.exec(src);
    if (!m) break;
    const open = m.index + m[0].length - 1;
    const close = closing(src, open);
    if (close < 0) break;
    aggregates.push({ fn: m[1], inner: src.slice(open + 1, close) });
    src = `${src.slice(0, m.index)}Me.vdbAgg(${aggregateBase + aggregates.length - 1})${src.slice(close + 1)}`;
  }
  let out = '';
  for (let i = 0; i < src.length;) {
    const c = src[i];
    if (c === '"') {
      const j = src.indexOf('"', i + 1);
      const end = j < 0 ? src.length : j + 1;
      out += src.slice(i, end);
      i = end;
      continue;
    }
    const prev = out.trimEnd().slice(-1);
    const member = prev === '.' || prev === '!';
    if (c === '[') {
      const j = src.indexOf(']', i);
      const name = src.slice(i + 1, j < 0 ? src.length : j);
      out += member ? `[${name}]` : `Me![${name}]`;
      i = j < 0 ? src.length : j + 1;
      continue;
    }
    const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
    if (id) {
      const word = id[0];
      const after = src.slice(i + word.length).trimStart();
      out += !member && !after.startsWith('(') && known.has(word.toLowerCase()) ? `Me![${word}]` : word;
      i += word.length;
      continue;
    }
    out += c;
    i++;
  }
  return { vba: out, aggregates };
}

/** The hidden function of calculated control number `n`. */
export const calcFunctionName = (n: number) => `vdb_Calc${n}`;

/** The function's source; an error inside gives "#Error" as the classic tool shows it. */
export function calcFunction(n: number, vba: string): string {
  const f = calcFunctionName(n);
  return `Public Function ${f}() As Variant\nOn Error GoTo vdbErr\n${f} = (${vba})\nExit Function\nvdbErr:\n${f} = "#Error"\nEnd Function\n`;
}

/** True when the generated function compiles on its own. */
export function compiles(fnSource: string): boolean {
  try {
    return findSyntaxErrors(fnSource, 'calc').length === 0;
  } catch {
    return false;
  }
}

/** SQLite SQL for an aggregate over `fromSql` (the table, quoted, or a subquery), or null when it cannot be translated. */
export function aggregateSql(a: Aggregate, anchor: string): string | null {
  const t = `[${anchor.replace(/]/g, ']]')}]`;
  try {
    const out = translate(`SELECT ${a.fn}(${a.inner}) FROM ${t}`).sql;
    const m = /^SELECT ([\s\S]*) FROM \[[^\]]*(?:]][^\]]*)*\]$/.exec(out);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}
