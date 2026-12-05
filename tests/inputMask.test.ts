import { describe, expect, it } from 'vitest';
import { deleteBack, deleteForward, emptyDisplay, fillFromText, fromStored, insertChar, isPasswordMask, maskedText, parseMask, toStored, validateDisplay, type InputMask } from '../src/schema/inputMask';

const mk = (s: string): InputMask => parseMask(s)!;

/** Types `text` from the first slot. */
function type(m: InputMask, text: string, start?: { display: string; caret: number }): { display: string; caret: number } {
  let st = start ?? { display: emptyDisplay(m), caret: m.tokens.findIndex(t => t.slot) };
  for (const ch of text) { const r = insertChar(m, st.display, st.caret, ch); if (r) st = r; }
  return st;
}

describe('parseMask', () => {
  it('has no mask for blank', () => { expect(parseMask('')).toBeNull(); expect(parseMask(undefined)).toBeNull(); });
  it('reads the three sections', () => {
    const m = mk('(999) 000-0000;0;*');
    expect(m.storeLiterals).toBe(true);
    expect(m.placeholder).toBe('*');
    expect(emptyDisplay(m)).toBe('(***) ***-****');
    const n = mk('00/00;1;');
    expect(n.storeLiterals).toBe(false);
    expect(n.placeholder).toBe('_');
    expect(mk('00;;#').placeholder).toBe('#');
  });
  it('handles escapes and quoted literals', () => {
    expect(emptyDisplay(mk('\\0 0'))).toBe('0 _');
    expect(emptyDisplay(mk('"ID-"000'))).toBe('ID-___');
    expect(emptyDisplay(mk('0\\;0;0'))).toBe('_;_');
  });
  it('knows the Password mask', () => {
    expect(isPasswordMask(' password ')).toBe(true);
    expect(parseMask('Password')!.password).toBe(true);
    expect(maskedText('Password', 'abc')).toBe('***');
  });
});

describe('typing', () => {
  it('rejects characters a slot does not take', () => {
    const m = mk('000');
    expect(insertChar(m, emptyDisplay(m), 0, 'a')).toBeNull();
    expect(insertChar(m, emptyDisplay(m), 0, ' ')).toBeNull();
    expect(insertChar(m, emptyDisplay(m), 0, '5')).toEqual({ display: '5__', caret: 1 });
  });
  it('per mask character', () => {
    const t = (mask: string, ch: string) => insertChar(mk(mask), emptyDisplay(mk(mask)), 0, ch) !== null;
    expect(t('9', '4') && t('9', ' ') && !t('9', 'x') && !t('9', '+')).toBe(true);
    expect(t('#', '+') && t('#', '-') && t('#', '3') && !t('#', 'x')).toBe(true);
    expect(t('L', 'x') && !t('L', '3')).toBe(true);
    expect(t('?', 'x') && !t('?', '3')).toBe(true);
    expect(t('A', 'x') && t('A', '3') && !t('A', '-')).toBe(true);
    expect(t('a', 'x') && t('a', '3') && !t('a', '-')).toBe(true);
    expect(t('&', '-') && t('&', ' ')).toBe(true);
    expect(t('C', '-') && t('C', ' ')).toBe(true);
  });
  it('skips literals and fills slots', () => {
    const m = mk('(000) 00');
    expect(type(m, '12345').display).toBe('(123) 45');
    expect(type(m, '12345').caret).toBe(8);
  });
  it('stops at the end', () => {
    const m = mk('00');
    const st = type(m, '123');
    expect(st.display).toBe('12');
  });
  it('applies < and >', () => {
    expect(type(mk('>LLL'), 'abc').display).toBe('ABC');
    expect(type(mk('<LLL'), 'ABC').display).toBe('abc');
    expect(type(mk('>L<LL'), 'abc').display).toBe('Abc');
  });
  it('a space clears an optional digit slot', () => {
    const m = mk('999');
    const st = type(m, '1 3');
    expect(st.display).toBe('1_3');
  });
  it('overwrites from the caret', () => {
    const m = mk('000');
    const st = type(m, '9', { display: '123', caret: 1 });
    expect(st.display).toBe('193');
  });
  it('fills from the right with !', () => {
    const m = mk('!000');
    expect(type(m, '1').display).toBe('__1');
    expect(type(m, '12').display).toBe('_12');
    expect(type(m, '123').display).toBe('123');
    expect(type(m, '1234').display).toBe('123');
    expect(deleteBack(m, '123', 3).display).toBe('_12');
  });
});

describe('deleting', () => {
  const m = mk('(000) 00');
  it('backspace clears the slot before the caret, skipping literals', () => {
    expect(deleteBack(m, '(123) 45', 7)).toEqual({ display: '(123) _5', caret: 6 });
    expect(deleteBack(m, '(123) 45', 5)).toEqual({ display: '(12_) 45', caret: 3 });
    expect(deleteBack(m, '(123) 45', 1)).toEqual({ display: '(123) 45', caret: 1 });
  });
  it('delete clears the slot at the caret', () => {
    expect(deleteForward(m, '(123) 45', 1)).toEqual({ display: '(_23) 45', caret: 2 });
    expect(deleteForward(m, '(123) 45', 4)).toEqual({ display: '(123) _5', caret: 7 });
  });
});

describe('stored values', () => {
  it('stores only typed characters by default', () => {
    const m = mk('(000) 000');
    const d = type(m, '555123').display;
    expect(toStored(m, d)).toBe('555123');
    expect(fromStored(m, '555123')).toBe('(555) 123');
    expect(fromStored(m, '55')).toBe('(55_) ___');
  });
  it('stores literals with section 2 = 0', () => {
    const m = mk('00/00;0;_');
    const d = type(m, '1231').display;
    expect(toStored(m, d)).toBe('12/31');
    expect(fromStored(m, '12/31')).toBe('12/31');
    expect(fromStored(m, '12/')).toBe('12/__');
  });
  it('is null when nothing was typed', () => {
    const m = mk('(000) 000');
    expect(toStored(m, emptyDisplay(m))).toBeNull();
    expect(fromStored(m, null)).toBe(emptyDisplay(m));
    expect(fromStored(m, '')).toBe(emptyDisplay(m));
  });
  it('round trips with an uppercase mask and a right-to-left one', () => {
    const m = mk('>LL-00');
    expect(toStored(m, type(m, 'ab12').display)).toBe('AB12');
    const r = mk('!999');
    expect(fromStored(r, '12')).toBe('_12');
    expect(toStored(r, '_12')).toBe('12');
  });
  it('shows stored values without placeholders', () => {
    expect(maskedText('(000) 000', '555123')).toBe('(555) 123');
    expect(maskedText('(000) 000', '55')).toBe('(55 )');
    expect(maskedText('000', null)).toBeNull();
    expect(maskedText('', 'x')).toBeNull();
  });
  it('fills from pasted text, skipping mask literals', () => {
    const m = mk('(000) 000');
    expect(fillFromText(m, '(555) 123')).toBe('(555) 123');
    expect(fillFromText(m, '555123')).toBe('(555) 123');
    expect(fillFromText(m, '55a')).toBeNull();
  });
});

describe('validation', () => {
  const m = mk('00-LL?');
  it('accepts an empty field', () => { expect(validateDisplay(m, emptyDisplay(m), '00-LL?')).toBeNull(); });
  it('needs required slots only', () => {
    expect(validateDisplay(m, type(m, '12ab').display, '00-LL?')).toBeNull();
    expect(validateDisplay(m, type(m, '12a').display, '00-LL?')).toMatch(/^The value you entered isn't appropriate for the input mask '00-LL\?' specified for this field/);
    expect(validateDisplay(m, type(m, '1').display, '00-LL?')).not.toBeNull();
  });
});
