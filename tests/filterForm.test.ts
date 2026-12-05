import { describe, expect, it } from 'vitest';
import { CriterionError, criterionWhere, formWhere } from '../src/datasheet/filterForm';
import { newField } from '../src/schema/types';

const txt = newField('Name');
const num = { ...newField('Age', 'number'), numberSize: 'integer' as const };
const yn = newField('Ok', 'yesno');
const w = (f = txt, t = '') => criterionWhere(f, t);

describe('criterionWhere', () => {
  it('blank is no criterion', () => { expect(w(txt, '  ')).toBeNull(); });
  it('plain value is equality, text without case', () => {
    expect(w(txt, 'Ada')).toEqual({ sql: '"Name" = ? COLLATE NOCASE', params: ['Ada'] });
    expect(w(num, '5')).toEqual({ sql: '"Age" = ?', params: [5] });
    expect(w(txt, '"Ada Lovelace"')!.params).toEqual(['Ada Lovelace']);
  });
  it('comparison operators', () => {
    expect(w(num, '>5')).toEqual({ sql: '"Age" > ?', params: [5] });
    expect(w(num, '<= 7')).toEqual({ sql: '"Age" <= ?', params: [7] });
    expect(w(num, '<>3')).toEqual({ sql: '"Age" <> ?', params: [3] });
  });
  it('Like and wildcards', () => {
    expect(w(txt, 'Like "A*"')).toEqual({ sql: `"Name" LIKE ? ESCAPE '\\'`, params: ['A%'] });
    expect(w(txt, 'Like "?b%"')!.params).toEqual(['_b\\%']);
    expect(w(txt, 'A*')!.params).toEqual(['A%']);
  });
  it('Is Null, Between, In, Not', () => {
    expect(w(num, 'Is Null')!.sql).toBe('"Age" IS NULL');
    expect(w(num, 'is not null')!.sql).toBe('"Age" IS NOT NULL');
    expect(w(num, 'Between 1 And 5')).toEqual({ sql: '"Age" BETWEEN ? AND ?', params: [1, 5] });
    expect(w(num, 'In (1, 2, 3)')).toEqual({ sql: '"Age" IN (?, ?, ?)', params: [1, 2, 3] });
    expect(w(num, 'Not 4')).toEqual({ sql: 'NOT COALESCE("Age" = ?, 0)', params: [4] });
  });
  it('Or and And inside one criterion', () => {
    expect(w(txt, '"a" Or "b"')).toEqual({ sql: '("Name" = ? COLLATE NOCASE OR "Name" = ? COLLATE NOCASE)', params: ['a', 'b'] });
    expect(w(num, '>1 And <5')).toEqual({ sql: '("Age" > ? AND "Age" < ?)', params: [1, 5] });
    // quoted "or" is data
    expect(w(txt, '"salt or pepper"')!.params).toEqual(['salt or pepper']);
  });
  it('yes/no', () => { expect(w(yn, 'Yes')!.params).toEqual([1]); });
  it('rejects values that do not fit the field', () => {
    expect(() => w(num, '>abc')).toThrow(CriterionError);
    expect(() => w(num, '>')).toThrow(CriterionError);
  });
});

describe('formWhere', () => {
  it('ANDs fields within a tab and ORs tabs', () => {
    const r = formWhere([txt, num], [{ Name: 'A*', Age: '>5' }, { Age: '1' }])!;
    expect(r.sql).toBe(`(("Name" LIKE ? ESCAPE '\\') AND ("Age" > ?)) OR (("Age" = ?))`);
    expect(r.params).toEqual(['A%', 5, 1]);
  });
  it('is null when everything is blank', () => { expect(formWhere([txt], [{}, { Name: '' }])).toBeNull(); });
});
