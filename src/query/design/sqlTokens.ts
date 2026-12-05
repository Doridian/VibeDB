// A small Jet SQL tokenizer for the Design view: enough to find clauses, split lists and conditions at the top level
// (outside strings, [names], #dates# and parentheses) and to slice the original text back out.

export interface Tok {
  t: 'word' | 'str' | 'br' | 'num' | 'sym' | 'date';
  s: string;
  pos: number;
  end: number;
  /** Parenthesis nesting around the token ('(' and ')' belong to the outer level). */
  depth: number;
}

const WORD = /[\p{L}_][\p{L}\p{N}_$]*/uy;
const NUM = /\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

/** Null when a string, [name] or #date# is not closed. A trailing semicolon is dropped. */
export function tokenize(sql: string): Tok[] | null {
  const out: Tok[] = [];
  let depth = 0;
  let i = 0;
  const push = (t: Tok['t'], end: number, d = depth) => { out.push({ t, s: sql.slice(i, end), pos: i, end, depth: d }); i = end; };
  while (i < sql.length) {
    const c = sql[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '"' || c === "'") {
      let j = i + 1;
      for (;;) {
        if (j >= sql.length) return null;
        if (sql[j] === c) { if (sql[j + 1] === c) { j += 2; continue; } break; }
        j++;
      }
      push('str', j + 1);
    } else if (c === '[' || c === '#') {
      const j = sql.indexOf(c === '[' ? ']' : '#', i + 1);
      if (j < 0) return null;
      push(c === '[' ? 'br' : 'date', j + 1);
    } else if (c === '-' && sql[i + 1] === '-') {
      const j = sql.indexOf('\n', i);
      i = j < 0 ? sql.length : j;
    } else {
      WORD.lastIndex = i; NUM.lastIndex = i;
      const w = WORD.exec(sql), n = NUM.exec(sql);
      if (w) push('word', WORD.lastIndex);
      else if (n) push('num', NUM.lastIndex);
      else if (c === '(') { push('sym', i + 1); depth++; }
      else if (c === ')') { depth = Math.max(0, depth - 1); push('sym', i + 1); }
      else push('sym', /^(<>|<=|>=)/.test(sql.slice(i, i + 2)) ? i + 2 : i + 1);
    }
  }
  while (out.length && out[out.length - 1].s === ';') out.pop();
  return out;
}

export const isWord = (t: Tok | undefined, w: string): boolean => t?.t === 'word' && t.s.toUpperCase() === w;
export const isSym = (t: Tok | undefined, s: string): boolean => t?.t === 'sym' && t.s === s;

export const textOf = (sql: string, toks: Tok[]): string => (toks.length ? sql.slice(toks[0].pos, toks[toks.length - 1].end).trim() : '');

/** Splits at the tokens `sep` accepts (called with the token and its index in `toks`), ignoring deeper nesting than the first token's. */
export function splitAt(toks: Tok[], sep: (t: Tok, i: number) => boolean): Tok[][] {
  const base = toks.length ? Math.min(...toks.map(t => t.depth)) : 0;
  const parts: Tok[][] = [[]];
  toks.forEach((t, i) => {
    if (t.depth === base && sep(t, i)) parts.push([]);
    else parts[parts.length - 1].push(t);
  });
  return parts;
}

export const splitCommas = (toks: Tok[]): Tok[][] => (toks.length ? splitAt(toks, t => isSym(t, ',')) : []);

/** Splits at top-level AND / OR; the AND of `Between x And y` belongs to the Between. */
export function splitBoolean(toks: Tok[], word: 'AND' | 'OR'): Tok[][] {
  let between = false;
  return splitAt(toks, t => {
    if (isWord(t, 'BETWEEN')) between = true;
    if (word === 'AND' && between && isWord(t, 'AND')) { between = false; return false; }
    return isWord(t, word);
  });
}

/** `toks` without one pair of parentheses that wraps all of it. */
export function unwrap(toks: Tok[]): Tok[] {
  let cur = toks;
  while (cur.length > 2 && isSym(cur[0], '(') && isSym(cur[cur.length - 1], ')') && cur[0].depth === cur[cur.length - 1].depth
    && !cur.slice(1, -1).some(t => t.depth === cur[0].depth)) cur = cur.slice(1, -1);
  return cur;
}
