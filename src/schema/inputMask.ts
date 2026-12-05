// Input Masks, DOM-free. A mask is up to three ";"-separated sections: the mask itself, whether literal characters are
// stored (0) or only the typed ones (1 or blank), and the placeholder character shown for an empty slot ("_" by default).
//
// Mask characters: 0 digit (required) | 9 digit or space (optional) | # digit, space, + or - (optional) | L letter
// (required) | ? letter (optional) | A letter or digit (required) | a letter or digit (optional) | & any character or
// space (required) | C any character or space (optional) | < lower case from here | > upper case from here |
// ! fill from the right | \x the character x | "text" literal text. Anything else is a literal. The mask "Password"
// shows asterisks instead of the value.
//
// The editor works on a "display" string: one character per mask position, literals in place, the placeholder in empty
// slots. Slots overwrite (as in the classic editor); `insertChar`, `deleteBack` and `deleteForward` return the new display
// and caret, and `toStored` takes the typed characters out of it.

export type SlotKind = '0' | '9' | '#' | 'L' | '?' | 'A' | 'a' | '&' | 'C';
export type CaseMode = 'none' | 'lower' | 'upper';

export interface MaskSlot { slot: true; kind: SlotKind; required: boolean; caseMode: CaseMode }
export interface MaskLiteral { slot: false; ch: string }
export type MaskToken = MaskSlot | MaskLiteral;

export interface InputMask {
  tokens: MaskToken[];
  /** Section 2 is 0: the stored value includes the literal characters. */
  storeLiterals: boolean;
  placeholder: string;
  rightToLeft: boolean;
  /** "Password": no editing rules, the value is shown as asterisks. */
  password: boolean;
}

export interface EditResult { display: string; caret: number }

const SLOT_CHARS = '09#L?AaC&';
const REQUIRED = new Set<string>(['0', 'L', 'A', '&']);

/** The mask is the Password mask (any case). */
export const isPasswordMask = (mask: string | undefined): boolean => (mask ?? '').trim().toLowerCase() === 'password';

/** Splits at ";" outside quotes and not escaped by a backslash. */
function sections(mask: string): string[] {
  const out: string[] = [''];
  let quote = false;
  for (let i = 0; i < mask.length; i++) {
    const c = mask[i];
    if (c === '\\' && i + 1 < mask.length) { out[out.length - 1] += c + mask[++i]; continue; }
    if (c === '"') quote = !quote;
    if (c === ';' && !quote) { out.push(''); continue; }
    out[out.length - 1] += c;
  }
  return out;
}

/** Parses a mask; null when it is empty (no mask). */
export function parseMask(mask: string | undefined): InputMask | null {
  if (mask === undefined || mask.trim() === '') return null;
  if (isPasswordMask(mask)) return { tokens: [], storeLiterals: false, placeholder: '_', rightToLeft: false, password: true };
  const [body, store = '', ph = ''] = sections(mask);
  const tokens: MaskToken[] = [];
  let caseMode: CaseMode = 'none';
  let rightToLeft = false;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '\\') { if (i + 1 < body.length) tokens.push({ slot: false, ch: body[++i] }); }
    else if (c === '"') {
      const end = body.indexOf('"', i + 1);
      const text = body.slice(i + 1, end < 0 ? body.length : end);
      for (const ch of text) tokens.push({ slot: false, ch });
      i = end < 0 ? body.length : end;
    } else if (c === '<') caseMode = 'lower';
    else if (c === '>') caseMode = 'upper';
    else if (c === '!') rightToLeft = true;
    else if (SLOT_CHARS.includes(c)) tokens.push({ slot: true, kind: c as SlotKind, required: REQUIRED.has(c), caseMode });
    else tokens.push({ slot: false, ch: c });
  }
  return { tokens, storeLiterals: store.trim() === '0', placeholder: ph.length ? ph[0] : '_', rightToLeft, password: false };
}

const isDigit = (c: string) => c >= '0' && c <= '9';
const isLetter = (c: string) => c.length === 1 && c.toLowerCase() !== c.toUpperCase();

/** Whether `ch` may be typed into a slot of `kind`. */
function accepts(kind: SlotKind, ch: string): boolean {
  switch (kind) {
    case '0': return isDigit(ch);
    case '9': return isDigit(ch) || ch === ' ';
    case '#': return isDigit(ch) || ch === ' ' || ch === '+' || ch === '-';
    case 'L': case '?': return isLetter(ch);
    case 'A': case 'a': return isLetter(ch) || isDigit(ch);
    default: return ch.length === 1;
  }
}

const withCase = (t: MaskSlot, ch: string) => (t.caseMode === 'lower' ? ch.toLowerCase() : t.caseMode === 'upper' ? ch.toUpperCase() : ch);

/** The display of an empty field: literals and placeholders. */
export function emptyDisplay(m: InputMask): string {
  return m.tokens.map(t => (t.slot ? m.placeholder : t.ch)).join('');
}

/** Positions of the slots in the display. */
const slotIndexes = (m: InputMask): number[] => m.tokens.flatMap((t, i) => (t.slot ? [i] : []));

/** The characters typed so far, in order (empty slots left out). */
export function typedChars(m: InputMask, display: string): string[] {
  const out: string[] = [];
  for (const i of slotIndexes(m)) if (display[i] !== undefined && display[i] !== m.placeholder) out.push(display[i]);
  return out;
}

export function isEmptyDisplay(m: InputMask, display: string): boolean {
  return typedChars(m, display).every(c => c === ' ');
}

/** Lays `chars` into the slots (right-aligned for "!" masks, else left to right with each slot's own rule). */
function layout(m: InputMask, chars: string[]): string[] {
  const idx = slotIndexes(m);
  const cells: string[] = m.tokens.map(t => (t.slot ? m.placeholder : t.ch));
  const n = idx.length;
  chars.slice(0, n).forEach((c, k) => { cells[idx[m.rightToLeft ? n - chars.length + k : k]] = c; });
  return cells;
}

/** Types `ch` at `caret` (overwriting the next slot at or after it). Null when the character is not allowed there. */
export function insertChar(m: InputMask, display: string, caret: number, ch: string): EditResult | null {
  if (ch.length !== 1) return null;
  if (m.rightToLeft) {
    const chars = typedChars(m, display);
    if (chars.length >= slotIndexes(m).length) return null;
    const slotNo = slotIndexes(m).length - chars.length - 1;
    const t = m.tokens[slotIndexes(m)[slotNo]] as MaskSlot;
    if (!accepts(t.kind, ch)) return null;
    const next = layout(m, [...chars, withCase(t, ch)]);
    return { display: next.join(''), caret: m.tokens.length };
  }
  let i = caret;
  while (i < m.tokens.length && !m.tokens[i].slot) i++;
  if (i >= m.tokens.length) return null;
  const t = m.tokens[i] as MaskSlot;
  if (!accepts(t.kind, ch)) return null;
  const cells = display.split('');
  // a space in an optional digit slot clears it
  cells[i] = ch === ' ' && !t.required && (t.kind === '9' || t.kind === '#') ? m.placeholder : withCase(t, ch);
  let next = i + 1;
  while (next < m.tokens.length && !m.tokens[next].slot) next++;
  return { display: cells.join(''), caret: next >= m.tokens.length ? m.tokens.length : next };
}

/** Backspace: clears the slot before the caret (the last typed character in a "!" mask). */
export function deleteBack(m: InputMask, display: string, caret: number): EditResult {
  if (m.rightToLeft) {
    const chars = typedChars(m, display);
    chars.pop();
    return { display: layout(m, chars).join(''), caret: m.tokens.length };
  }
  let i = Math.min(caret, m.tokens.length) - 1;
  while (i >= 0 && !m.tokens[i].slot) i--;
  if (i < 0) return { display, caret: firstSlot(m) };
  const cells = display.split('');
  cells[i] = m.placeholder;
  return { display: cells.join(''), caret: i };
}

/** Delete: clears the slot at or after the caret. */
export function deleteForward(m: InputMask, display: string, caret: number): EditResult {
  if (m.rightToLeft) return deleteBack(m, display, caret);
  let i = caret;
  while (i < m.tokens.length && !m.tokens[i].slot) i++;
  if (i >= m.tokens.length) return { display, caret };
  const cells = display.split('');
  cells[i] = m.placeholder;
  return { display: cells.join(''), caret: i + 1 };
}

export function firstSlot(m: InputMask): number {
  const i = m.tokens.findIndex(t => t.slot);
  return i < 0 ? 0 : i;
}

/** The display for a stored value (typed characters, or a whole value with literals when literals are stored). */
export function fromStored(m: InputMask, value: string | null): string {
  if (value === null || value === '') return emptyDisplay(m);
  const idx = slotIndexes(m);
  if (m.storeLiterals) {
    const cells = m.tokens.map(t => (t.slot ? m.placeholder : t.ch));
    for (const i of idx) {
      const c = value[i];
      if (c !== undefined && !(c === ' ' && !(m.tokens[i] as MaskSlot).required)) cells[i] = c;
    }
    return cells.join('');
  }
  return layout(m, [...value].slice(0, idx.length)).join('');
}

/** What is stored for `display`: null when nothing was typed. */
export function toStored(m: InputMask, display: string): string | null {
  if (isEmptyDisplay(m, display)) return null;
  if (m.storeLiterals) {
    return m.tokens.map((t, i) => (t.slot ? (display[i] === m.placeholder || display[i] === undefined ? ' ' : display[i]) : t.ch)).join('').replace(/ +$/, '');
  }
  return typedChars(m, display).join('');
}

export const MASK_ERROR = "The value you entered isn't appropriate for the input mask '%' specified for this field.";

/** Null when `display` is fine (nothing typed, or every required slot filled); else the message to show. */
export function validateDisplay(m: InputMask, display: string, mask: string): string | null {
  if (isEmptyDisplay(m, display)) return null;
  const idx = slotIndexes(m);
  for (const i of idx) {
    const t = m.tokens[i] as MaskSlot;
    if (t.required && (display[i] === m.placeholder || display[i] === undefined)) return MASK_ERROR.replace('%', mask);
  }
  return null;
}

/** The text a cell shows for a stored value: literals around the typed characters, empty slots blank; password: asterisks. */
export function maskedText(mask: string | undefined, value: string | null): string | null {
  const m = parseMask(mask);
  if (!m || value === null) return null;
  if (m.password) return '*'.repeat(value.length);
  const display = fromStored(m, value);
  return [...display].map((c, i) => (m.tokens[i]?.slot && c === m.placeholder ? ' ' : c)).join('').replace(/[\s]+$/, '');
}

/** Parses typed (or pasted) whole text against the mask: the display, or null when a character does not fit. */
export function fillFromText(m: InputMask, text: string): string | null {
  let d = emptyDisplay(m), caret = firstSlot(m), lit = 0;
  for (const ch of text) {
    // literal characters of the mask in the pasted text are skipped
    if (!m.rightToLeft) {
      let j = lit;
      while (j < m.tokens.length && !m.tokens[j].slot && (m.tokens[j] as MaskLiteral).ch !== ch) j++;
      const t = m.tokens[j];
      if (t && !t.slot) { lit = j + 1; continue; }
    }
    let at = caret;
    while (at < m.tokens.length && !m.tokens[at].slot) at++;
    const r = insertChar(m, d, caret, ch);
    if (!r) return null;
    d = r.display; caret = r.caret; lit = at + 1;
  }
  return d;
}
