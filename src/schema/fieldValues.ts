// Field values between the database and the user: what a cell shows (Format, Decimal Places), what typing into it stores
// (with the classic "The value you entered isn't valid for this field" checks), Default Values for a new record, and
// Validation Rules. Shared by the Datasheet and, later, bound form controls.

import type { DbValue } from '../backend/vdbApi';
import { formatValue, generalDateText, localeDateParser } from '@vb/lang/builtins/format';
import { compileCriteria } from '@vb/run/data/criteria';
import { dateText, fieldKind, parseDateText, toVB, type FieldKind } from '@vb/run/data/dbValues';
import { Null, dateFrom, parseNumberText, type VBDate, type VBValue } from '@vb/lang/values';
import { declType } from './ddl';
import { TEXT_SIZE_DEFAULT, type FieldDef, type TableDef } from './types';

export const DEFAULT_LOCALE = 'en-US';

/** The FieldKind VibeBasic's recordsets give this field (from its declared type, as they see it). */
export const kindOf = (f: FieldDef): FieldKind => (f.type === 'autonumber' ? 'long' : fieldKind(declType(f)));

/** The value as VBA sees it (a Date for dates, a Boolean for Yes/No ...). */
export const vbValueOf = (f: FieldDef, v: DbValue): VBValue => toVB(v, kindOf(f));

/** The format a field shows with when its Format property is empty. */
function implicitFormat(f: FieldDef): string {
  if (f.type === 'currency') return 'Currency';
  if (f.type === 'yesno') return 'Yes/No';
  return '';
}

/** What a cell shows: the value through the field's Format (and Decimal Places). Null shows as ''. */
export function displayText(f: FieldDef, v: DbValue, locale = DEFAULT_LOCALE): string {
  if (v === null) return '';
  if (typeof v === 'object') return f.type === 'ole' ? 'Long binary data' : '(Binary data)';
  const vb = vbValueOf(f, v);
  let fmt = f.format?.trim() || implicitFormat(f);
  if (typeof vb === 'number' && typeof f.decimalPlaces === 'number' && ['fixed', 'standard', 'currency', 'percent', ''].includes(fmt.toLowerCase())) {
    const dp = f.decimalPlaces > 0 ? `.${'0'.repeat(f.decimalPlaces)}` : '';
    const base = ({ fixed: `0${dp}`, standard: `#,##0${dp}`, currency: `$#,##0${dp};($#,##0${dp})`, percent: `0${dp}%`, '': `0${dp}` } as Record<string, string>)[fmt.toLowerCase()];
    fmt = base;
  }
  if (fmt === '') {
    if (typeof vb === 'object' && vb !== null && (vb as VBDate).kind === 'date') return generalDateText((vb as VBDate).serial, locale);
    return typeof vb === 'string' ? vb : String(typeof vb === 'boolean' ? (vb ? -1 : 0) : vb);
  }
  try {
    return formatValue(vb, fmt, locale);
  } catch {
    return String(v);
  }
}

/** The text an editor starts with: the value without display formatting (a date in General Date, numbers plain). */
export function editText(f: FieldDef, v: DbValue, locale = DEFAULT_LOCALE): string {
  if (v === null) return '';
  if (typeof v === 'object') return '';
  const vb = vbValueOf(f, v);
  if (typeof vb === 'object' && vb !== null && (vb as VBDate).kind === 'date') return generalDateText((vb as VBDate).serial, locale);
  if (typeof vb === 'boolean') return vb ? 'Yes' : 'No';
  return String(vb);
}

export type ParseResult = { ok: true; value: DbValue } | { ok: false; error: string };

const INVALID = "The value you entered isn't valid for this field.";
const bad = (error = INVALID): ParseResult => ({ ok: false, error });
const good = (value: DbValue): ParseResult => ({ ok: true, value });

const RANGES: Record<string, [number, number]> = {
  byte: [0, 255], integer: [-32768, 32767], long: [-2147483648, 2147483647],
};

/** A date typed by the user: the locale's short date / time, ISO, or a month name the way CDate reads it. */
export function parseDateInput(text: string, locale = DEFAULT_LOCALE): VBDate | undefined {
  const s = text.trim();
  return parseDateText(s) ?? localeDateParser(locale)(s);
}

/**
 * What typing `text` into field `f` stores. Empty text stores Null (a zero-length string only where Allow Zero Length
 * says so and the text is "" typed literally). Required and the Validation Rule are checked separately (validateField).
 */
export function parseInput(f: FieldDef, text: string, locale = DEFAULT_LOCALE): ParseResult {
  const s = text.trim();
  if (f.type === 'autonumber') return bad('This field is an AutoNumber: the database sets it.');
  if (f.type === 'ole') return bad("OLE Object fields can't be typed into.");
  if (s === '') return good(null);
  switch (f.type) {
    case 'text': case 'memo': case 'hyperlink': {
      if (s === '""') return f.allowZeroLength ? good('') : bad('The field cannot contain a zero-length string.');
      const max = f.type === 'text' ? f.size ?? TEXT_SIZE_DEFAULT : Infinity;
      if (text.length > max) return bad(`The text is too long for this field (at most ${max} characters).`);
      return good(text);
    }
    case 'number': case 'currency': {
      const n = parseNumberText(s.replace(/%$/, ''));
      if (n === undefined || !Number.isFinite(n)) return bad();
      const v = s.endsWith('%') ? n / 100 : n;
      if (f.type === 'currency') return good(Math.round(v * 10000) / 10000);
      const size = f.numberSize ?? 'long';
      const range = RANGES[size];
      if (range) {
        const i = Math.round(v);
        if (i < range[0] || i > range[1]) return bad(`The value is out of range for a ${size === 'long' ? 'Long Integer' : size === 'integer' ? 'Integer' : 'Byte'} field (${range[0]} to ${range[1]}).`);
        return good(i);
      }
      if (size === 'decimal') return good(Number(v.toFixed(f.scale ?? 0)));
      if (size === 'single') return good(Math.fround(v));
      return good(v);
    }
    case 'datetime': {
      const d = parseDateInput(s, locale);
      return d ? good(dateText(d)) : bad();
    }
    case 'yesno': {
      const l = s.toLowerCase();
      if (['yes', 'true', 'on', '-1', '1'].includes(l)) return good(1);
      if (['no', 'false', 'off', '0'].includes(l)) return good(0);
      return bad();
    }
  }
  return bad();
}

/** The value a new record starts with in `f` (Default Value), or null. Date() and Now() are evaluated now. */
export function defaultFor(f: FieldDef, now = new Date()): DbValue {
  const d = f.defaultValue?.trim();
  if (!d) return f.type === 'yesno' ? 0 : null;
  const l = d.toLowerCase();
  const today = dateFrom(now.getFullYear(), now.getMonth() + 1, now.getDate());
  if (l === 'date()') return f.type === 'datetime' ? dateText(today) : null;
  if (l === 'now()') return f.type === 'datetime' ? dateText(dateFrom(now.getFullYear(), now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes(), now.getSeconds())) : null;
  if (l === 'time()') return f.type === 'datetime' ? dateText({ kind: 'date', serial: (now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds()) / 86400 }) : null;
  const m = /^"((?:[^"]|"")*)"$/.exec(d) ?? /^'((?:[^']|'')*)'$/.exec(d);
  const text = m ? m[1].replace(/""/g, '"').replace(/''/g, "'") : /^#(.+)#$/.exec(d)?.[1] ?? d;
  if (f.type === 'yesno') return ['yes', 'true', 'on', '-1', '1'].includes(text.toLowerCase()) ? 1 : 0;
  const r = parseInput(f, text, 'en-US');
  return r.ok ? r.value : null;
}

// -- Validation Rules -----------------------------------------------------------------------------------------------

const VALUE = '[@value]';

/** Date(), Now() and Time() in a rule as #literals# (the criteria reader has no functions): ">=Date()" works. */
export function expandRuleFunctions(rule: string, now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  // outside quoted text only
  return rule.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'|\b(Date|Now|Time)\s*\(\s*\)/gi, (m, fn?: string) => {
    if (!fn) return m;
    const l = fn.toLowerCase();
    return l === 'date' ? `#${day}#` : l === 'now' ? `#${day} ${time}#` : `#${time}#`;
  });
}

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
    else if (l === 'between') expectOperand = false;
    else expectOperand = false;
  }
  return out.join('');
}

/** Why `rule` cannot be used (it can't be read), or null when it can. `field`: a field's rule (about its value). */
export function ruleProblem(rule: string, field: boolean): string | null {
  if (!rule.trim()) return null;
  try {
    compileCriteria(field ? fieldRuleCriteria(expandRuleFunctions(rule)) : expandRuleFunctions(rule));
    return null;
  } catch {
    return `VibeDB can't read the validation rule '${rule}'. Rules can use comparisons, Like, Between, In, Is Null, And, Or, Not, field names in [brackets], literal values and Date(), Now() and Time().`;
  }
}

/** The message to show when `v` breaks field `f`'s rules (Required, Allow Zero Length, Validation Rule), or null. */
export function validateField(f: FieldDef, v: DbValue): string | null {
  if (v === null && f.required) return `You must enter a value in the '${f.caption || f.name}' field.`;
  if (v === '' && f.allowZeroLength === false) return `The field '${f.caption || f.name}' cannot contain a zero-length string.`;
  const rule = f.validationRule?.trim();
  if (!rule) return null;
  let test: (field: (name: string) => VBValue) => boolean;
  try {
    test = compileCriteria(fieldRuleCriteria(expandRuleFunctions(rule)));
  } catch {
    return null;   // the designer refuses rules it can't read; one set by SQL is not enforced
  }
  const vb = v === null ? Null : vbValueOf(f, v);
  // Null passes any rule except Is Not Null (as in the classic engine: a comparison with Null is not False)
  let ok: boolean;
  try {
    ok = test(name => (name === '@value' ? vb : Null));
  } catch {
    ok = true;
  }
  if (ok || (v === null && !/\bis\s+not\s+null\b/i.test(rule))) return null;
  return f.validationText?.trim() || `One or more values are prohibited by the validation rule '${rule}' set for '${f.caption || f.name}'. Enter a value that the expression for this field can accept.`;
}

/** The message when record `values` (by field name, any case) breaks the table's Validation Rule, or null. */
export function validateRecord(t: TableDef, values: Record<string, DbValue>): string | null {
  const rule = t.validationRule?.trim();
  if (!rule) return null;
  let test: (field: (name: string) => VBValue) => boolean;
  try {
    test = compileCriteria(expandRuleFunctions(rule));
  } catch {
    return null;
  }
  const byName = new Map(Object.entries(values).map(([k, v]) => [k.toLowerCase(), v]));
  const fields = new Map(t.fields.map(f => [f.name.toLowerCase(), f]));
  let ok: boolean;
  try {
    ok = test(name => {
      const f = fields.get(name.toLowerCase());
      if (!f) throw new Error(`unknown field ${name}`);
      const v = byName.get(name.toLowerCase()) ?? null;
      return v === null ? Null : vbValueOf(f, v);
    });
  } catch {
    ok = true;
  }
  if (ok) return null;
  return t.validationText?.trim() || `One or more values are prohibited by the validation rule '${rule}' set for '${t.name}'. Enter a value that the expression for this field can accept.`;
}
