import { describe, expect, it } from 'vitest';
import {
  defaultFor, displayText, editText, fieldRuleCriteria, parseInput, ruleProblem, validateField, validateRecord,
} from '../src/schema/fieldValues';
import { newField, type FieldDef } from '../src/schema/types';

const num = (numberSize: FieldDef['numberSize'], extra: Partial<FieldDef> = {}): FieldDef => ({ ...newField('N', 'number'), numberSize, ...extra });

describe('fieldValues', () => {
  it('shows values through Format and Decimal Places', () => {
    expect(displayText(newField('C', 'currency'), 1234.5)).toBe('$1,234.50');
    expect(displayText(newField('Y', 'yesno'), 1)).toBe('Yes');
    expect(displayText({ ...newField('Y', 'yesno'), format: 'True/False' }, 0)).toBe('False');
    expect(displayText(num('double', { format: 'Fixed', decimalPlaces: 1 }), 2.25)).toBe('2.3');
    expect(displayText(newField('D', 'datetime'), '2026-12-05')).toBe('12/5/2026');
    expect(displayText({ ...newField('D', 'datetime'), format: 'yyyy' }, '2026-12-05 10:00:00')).toBe('2026');
    expect(displayText(newField('T'), null)).toBe('');
    expect(editText(newField('C', 'currency'), 1234.5)).toBe('1234.5');
  });

  it('parses what users type, refusing what does not fit', () => {
    expect(parseInput(num('long'), ' 42 ')).toEqual({ ok: true, value: 42 });
    expect(parseInput(num('byte'), '300').ok).toBe(false);
    expect(parseInput(num('long'), 'abc').ok).toBe(false);
    expect(parseInput(newField('C', 'currency'), '$1,234.56')).toEqual({ ok: true, value: 1234.56 });
    expect(parseInput(newField('D', 'datetime'), '12/5/2026')).toEqual({ ok: true, value: '2026-12-05' });
    expect(parseInput(newField('D', 'datetime'), '2026-12-05 13:45')).toEqual({ ok: true, value: '2026-12-05 13:45:00' });
    expect(parseInput(newField('D', 'datetime'), 'soon').ok).toBe(false);
    expect(parseInput(newField('Y', 'yesno'), 'yes')).toEqual({ ok: true, value: 1 });
    expect(parseInput({ ...newField('T'), size: 3 }, 'abcd').ok).toBe(false);
    expect(parseInput(newField('T'), '')).toEqual({ ok: true, value: null });
    expect(parseInput({ ...newField('T'), allowZeroLength: true }, '""')).toEqual({ ok: true, value: '' });
    expect(parseInput(newField('A', 'autonumber'), '1').ok).toBe(false);
  });

  it('evaluates Default Values', () => {
    const now = new Date(2026, 11, 5, 9, 30, 0);
    expect(defaultFor({ ...newField('D', 'datetime'), defaultValue: 'Date()' }, now)).toBe('2026-12-05');
    expect(defaultFor({ ...newField('D', 'datetime'), defaultValue: 'Now()' }, now)).toBe('2026-12-05 09:30:00');
    expect(defaultFor(newField('N', 'number'))).toBe(0);
    expect(defaultFor({ ...newField('T'), defaultValue: '"Bern"' })).toBe('Bern');
    expect(defaultFor(newField('Y', 'yesno'))).toBe(0);
    expect(defaultFor(newField('T'))).toBe(null);
  });

  it('checks field and table Validation Rules', () => {
    expect(fieldRuleCriteria('>0 And <100')).toBe('[@value] >0 And [@value] <100');
    expect(fieldRuleCriteria('Between 1 And 9')).toBe('[@value] Between 1 And 9');
    const f = num('long', { validationRule: '>0 And <100', validationText: 'Between 1 and 99, please.' });
    expect(validateField(f, 50)).toBe(null);
    expect(validateField(f, 150)).toBe('Between 1 and 99, please.');
    expect(validateField(f, null)).toBe(null);   // Null passes, unless Required
    expect(validateField({ ...f, required: true }, null)).toMatch(/must enter a value/);
    expect(validateField({ ...newField('T'), validationRule: 'Like "A*"' }, 'Bob')).toMatch(/prohibited/);
    expect(validateField({ ...newField('T'), validationRule: 'Is Not Null' }, null)).toMatch(/prohibited/);
    expect(validateField({ ...newField('T'), validationRule: 'In ("a", "b")' }, 'B')).toBe(null);
    expect(ruleProblem('>0 And <', true)).toMatch(/can't read/);
    expect(ruleProblem('>=Date()', true)).toBe(null);
    expect(ruleProblem('>=Len(x)', true)).toMatch(/can't read/);   // other functions: not yet
    const past = { ...newField('D', 'datetime'), validationRule: '<=Date()' };
    expect(validateField(past, '2000-01-01')).toBe(null);
    expect(validateField(past, '2999-01-01')).toMatch(/prohibited/);
    const t = { name: 'T', fields: [newField('Start', 'datetime'), newField('End', 'datetime')], indexes: [], validationRule: '[End] >= [Start]' };
    expect(validateRecord(t, { Start: '2026-01-02', End: '2026-01-01' })).toMatch(/prohibited/);
    expect(validateRecord(t, { start: '2026-01-01', end: '2026-01-02' })).toBe(null);
  });
});
