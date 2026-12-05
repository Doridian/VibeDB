// Validation Rules in the SQLite file: the rule shapes that translate to a CHECK constraint (comparisons, And/Or/Not,
// Between, In, Like, Is [Not] Null, literals, and for table rules fields in [brackets]). Anything else (Date(), Now(),
// other functions, names VibeDB does not know) stays app-only: the datasheet and forms still enforce it (fieldValues.ts).

import { lex, translateExpression } from '../query/jetSql';
import type { FieldDef, TableDef } from './types';

const VALUE = '[@value]';

/**
 * A field's Validation Rule as criteria about the value: a rule that starts with an operator (">0", "Between 1 And 9",
 * "Like 'A*'", "Is Not Null", ">0 And <100") is about the field itself, so the value is put in front of each such part.
 */
export function fieldRuleCriteria(rule: string): string {
  const out: string[] = [];
  const re = /"(?:[^"]|"")*"|'(?:[^']|'')*'|#[^#]*#|\[[^\]]*\]|\s+|[A-Za-z_][A-Za-z0-9_]*|<>|<=|>=|[<>=()]|[^\s]/g;
  let expectOperand = true;
  for (const m of rule.matchAll(re)) {
    const t = m[0];
    if (/^\s+$/.test(t)) { out.push(t); continue; }
    const l = t.toLowerCase();
    const isOp = ['<', '>', '=', '<>', '<=', '>='].includes(t) || ['like', 'between', 'is', 'in'].includes(l);
    if (expectOperand && isOp) out.push(`${VALUE} `);
    out.push(t);
    if (t === '(' || ['and', 'or', 'not'].includes(l)) expectOperand = true;
    else expectOperand = false;
  }
  return out.join('');
}

const SAFE_WORDS = new Set(['and', 'or', 'not', 'like', 'between', 'is', 'in', 'null', 'true', 'false', 'mod', 'escape']);
const SAFE_FUNCTIONS = new Set(['len', 'abs']);
const q = (s: string) => `"${s.replace(/"/g, '""')}"`;

/** `jet` as SQLite text when it is a shape a CHECK can hold; `names`: the fields it may name (lower case). Null otherwise. */
function checkSql(jet: string, names: ReadonlySet<string>): string | null {
  try {
    const ts = lex(jet);
    if (!ts.length) return null;
    for (let i = 0; i < ts.length; i++) {
      const t = ts[i];
      if (t.k === 'op' && ['.', '!', ';', ':', '?', '^'].includes(t.v)) return null;
      if (t.k === 'br' && t.v !== '@value' && !names.has(t.v.toLowerCase())) return null;
      if (t.k === 'id') {
        const l = t.v.toLowerCase();
        const call = ts[i + 1]?.k === 'op' && ts[i + 1].v === '(';
        if (SAFE_WORDS.has(l)) continue;   // In (...) is followed by a parenthesis too
        if (call ? !SAFE_FUNCTIONS.has(l) : !names.has(l)) return null;
      }
    }
    return translateExpression(jet);
  } catch {
    return null;
  }
}

/** The CHECK expression of a field's Validation Rule (about its value), or null when it has none or is app-only. */
export function fieldRuleSql(f: FieldDef): string | null {
  const rule = f.validationRule?.trim();
  if (!rule) return null;
  const sql = checkSql(fieldRuleCriteria(rule), new Set());
  return sql === null ? null : sql.split(VALUE).join(q(f.name));
}

/** The CHECK expression of a table's Validation Rule (about its fields), or null when it has none or is app-only. */
export function tableRuleSql(t: TableDef): string | null {
  const rule = t.validationRule?.trim();
  return rule ? checkSql(rule, new Set(t.fields.map(f => f.name.toLowerCase()))) : null;
}
