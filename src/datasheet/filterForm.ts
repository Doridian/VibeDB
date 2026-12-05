// Filter By Form criteria, DOM-free: the text typed under a field (">5", 'Like "A*"', "Between 1 And 5", "Is Null",
// '"x" Or "y"', a plain value = equality) becomes a SQL condition with parameters. The criteria of one "Look for"/"Or"
// tab are ANDed over the fields, the tabs are ORed. A small parser of its own: it does not depend on the query engine.

import type { DbValue } from '../backend/vdbApi';
import { parseInput } from '../schema/fieldValues';
import type { FieldDef } from '../schema/types';
import { q } from '../schema/ddl';

export interface Where { sql: string; params: DbValue[] }
/** The criteria of one tab, by field name. */
export type FormCriteria = Record<string, string>;

export class CriterionError extends Error {}

const isText = (f: FieldDef) => f.type === 'text' || f.type === 'memo' || f.type === 'hyperlink';

/** Splits `s` at the word `word` (case-insensitive, whole word) outside quotes, # delimiters and parentheses. */
function splitWord(s: string, word: string): string[] {
  const out: string[] = [];
  let depth = 0, quote = '', start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'" || c === '#') { quote = c; continue; }
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (depth === 0 && i > 0 && /\s/.test(s[i - 1]) && s.slice(i, i + word.length).toLowerCase() === word && (i + word.length >= s.length || /\s/.test(s[i + word.length]))) {
      out.push(s.slice(start, i));
      start = i + word.length;
      i = start - 1;
    }
  }
  out.push(s.slice(start));
  return out.map(x => x.trim()).filter(x => x !== '');
}

/** An operand as a value for field `f`: quotes and # removed, parsed as typed into the field. */
function operand(f: FieldDef, raw: string, resolve?: (text: string) => DbValue | undefined): DbValue {
  let t = raw.trim();
  const quoted = /^(["'])(.*)\1$/s.exec(t);
  if (quoted) t = quoted[2];
  else if (/^#.*#$/.test(t)) t = t.slice(1, -1);
  if (resolve) { const v = resolve(t); if (v !== undefined) return v; }
  if (isText(f)) return t;
  const r = parseInput(f, t);
  if (!r.ok) throw new CriterionError(`'${raw.trim()}' is not a valid criterion for the field '${f.caption || f.name}'.`);
  return r.value;
}

const hasWildcard = (s: string) => /[*?]/.test(s);
/** Access-style wildcards (* ?) as a LIKE pattern, % _ and \ escaped. */
function likePattern(s: string): string {
  return s.replace(/[\\%_]/g, c => '\\' + c).replace(/\*/g, '%').replace(/\?/g, '_');
}

function term(f: FieldDef, text: string, resolve?: (text: string) => DbValue | undefined): Where {
  const c = q(f.name);
  const coll = isText(f) ? ' COLLATE NOCASE' : '';
  let s = text.trim();
  let m: RegExpExecArray | null;
  if ((m = /^not\s+(.+)$/is.exec(s))) {
    const inner = term(f, m[1], resolve);
    return { sql: `NOT COALESCE(${inner.sql}, 0)`, params: inner.params };
  }
  if (/^is\s+null$/i.test(s)) return { sql: `${c} IS NULL`, params: [] };
  if (/^is\s+not\s+null$/i.test(s)) return { sql: `${c} IS NOT NULL`, params: [] };
  if ((m = /^like\s+(.+)$/is.exec(s))) {
    const v = operand({ ...f, type: 'text' }, m[1]);
    return { sql: `${c} LIKE ? ESCAPE '\\'`, params: [likePattern(String(v))] };
  }
  if ((m = /^between\s+(.+?)\s+and\s+(.+)$/is.exec(s))) {
    return { sql: `${c} BETWEEN ? AND ?`, params: [operand(f, m[1]), operand(f, m[2])] };
  }
  if ((m = /^in\s*\((.*)\)$/is.exec(s))) {
    const items = m[1].split(',').map(x => x.trim()).filter(x => x !== '');
    if (!items.length) throw new CriterionError('The In list is empty.');
    return { sql: `${c} IN (${items.map(() => '?').join(', ')})`, params: items.map(x => operand(f, x, resolve)) };
  }
  if ((m = /^(>=|<=|<>|!=|>|<|=)\s*(.*)$/s.exec(s))) {
    const op = m[1] === '!=' ? '<>' : m[1];
    if (m[2].trim() === '') throw new CriterionError(`The criterion '${s}' has no value after the operator.`);
    if (/^null$/i.test(m[2].trim())) return { sql: `${c} IS ${op === '<>' ? 'NOT ' : ''}NULL`, params: [] };
    if (isText(f) && hasWildcard(m[2]) && (op === '=' || op === '<>')) {
      return { sql: `${c} ${op === '<>' ? 'NOT ' : ''}LIKE ? ESCAPE '\\'`, params: [likePattern(String(operand(f, m[2])))] };
    }
    return { sql: `${c} ${op} ?${coll}`, params: [operand(f, m[2], resolve)] };
  }
  if (/^null$/i.test(s)) return { sql: `${c} IS NULL`, params: [] };
  if (isText(f) && hasWildcard(s) && !/^(["']).*\1$/s.test(s) || (isText(f) && /^(["'])[^"']*[*?][^"']*\1$/.test(s))) {
    return { sql: `${c} LIKE ? ESCAPE '\\'`, params: [likePattern(String(operand(f, s)))] };
  }
  s = s.trim();
  return { sql: `${c} = ?${coll}`, params: [operand(f, s, resolve)] };
}

/** The condition for one field's criteria text, or null for blank text. Throws CriterionError. */
export function criterionWhere(f: FieldDef, text: string, resolve?: (text: string) => DbValue | undefined): Where | null {
  if (text.trim() === '') return null;
  const branches = splitWord(text, 'or').map(branch => {
    // "Between 1 And 5" is one term
    if (/^between\s/i.test(branch.trim())) return [term(f, branch, resolve)];
    return splitWord(branch, 'and').map(a => term(f, a, resolve));
  });
  const sql = branches.map(ands => (ands.length > 1 ? `(${ands.map(a => a.sql).join(' AND ')})` : ands[0].sql)).join(' OR ');
  return { sql: branches.length > 1 ? `(${sql})` : sql, params: branches.flat().flatMap(a => a.params) };
}

/** The whole Filter By Form condition: tabs ORed, fields within a tab ANDed; null when every criterion is blank. */
export function formWhere(fields: FieldDef[], tabs: FormCriteria[], resolve?: (f: FieldDef, text: string) => DbValue | undefined): Where | null {
  const groups: Where[] = [];
  for (const tab of tabs) {
    const parts: Where[] = [];
    for (const f of fields) {
      const w = criterionWhere(f, tab[f.name] ?? '', resolve ? t => resolve(f, t) : undefined);
      if (w) parts.push(w);
    }
    if (parts.length) groups.push({ sql: parts.map(p => `(${p.sql})`).join(' AND '), params: parts.flatMap(p => p.params) });
  }
  if (!groups.length) return null;
  return { sql: groups.map(g => `(${g.sql})`).join(' OR '), params: groups.flatMap(g => g.params) };
}
