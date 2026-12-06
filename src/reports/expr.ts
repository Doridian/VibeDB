// Report expressions ('=Sum([Quantity])', '="Page " & [Page] & " of " & [Pages]', '=Format(Date(), "Long Date")'):
// parsed by VibeBasic's expression parser and evaluated here over VibeBasic's values, operators and built-in functions,
// with names resolved by the report engine (fields of the current record, other controls, Page and Pages) and the
// aggregates (Sum, Count, Avg, Min, Max, First, Last) over the rows of the band's group.
//
// The form runtime evaluates calculated controls inside a running VBA program; a report has no program (it is laid out
// twice, for [Pages], and often without code), so this small evaluator is enough and much cheaper.

import type { Expr, MissingArg } from '@vb/lang/ast';
import { parseExpression } from '@vb/lang/exprParser';
import { BUILTINS, CONSTANTS, type BuiltinCtx } from '@vb/lang/builtins';
import type { Host } from '@vb/lang/host';
import { localeDateParser } from '@vb/lang/builtins/format';
import { binaryOp, truthy, unaryOp } from '@vb/lang/interp/operators';
import { Empty, Null, NullT, parseDate, type VBValue } from '@vb/lang/values';

export const AGGREGATES = new Set(['sum', 'count', 'avg', 'min', 'max', 'first', 'last']);

/** `Count(*)` is not VBA: it is read as Count("*"). */
const STAR = '*';

export interface EvalEnv {
  /** A field, control, Page or Pages by name; undefined when the name is unknown. */
  name(name: string): VBValue | undefined;
  /** An aggregate over the band's rows; `arg` is evaluated per row ('*' = every row). */
  aggregate(fn: string, arg: Expr | typeof STAR): VBValue;
}

export class NameError extends Error {
  constructor(name: string) { super(`#Name? (${name})`); }
}

const ctx: BuiltinCtx = { host: {} as Host, locale: 'en-US' };

const cache = new Map<string, Expr | Error>();

/** Parses an expression (without the leading '='); throws a syntax error. Results are cached. */
export function parseReportExpr(src: string): Expr {
  let e = cache.get(src);
  if (!e) {
    try {
      e = parseExpression(src.replace(/\bCount\s*\(\s*\*\s*\)/gi, 'Count("*")'));
    } catch (err) {
      e = err instanceof Error ? err : new Error(String(err));
    }
    cache.set(src, e);
  }
  if (e instanceof Error) throw e;
  return e;
}

/** The names an expression reads (fields, controls, Page ...), lower case; aggregates' arguments included. */
export function namesIn(e: Expr | MissingArg, out = new Set<string>()): Set<string> {
  switch (e.kind) {
    case 'name': out.add(e.name.toLowerCase()); break;
    case 'binary': namesIn(e.left, out); namesIn(e.right, out); break;
    case 'unary': namesIn(e.operand, out); break;
    case 'call': for (const a of e.args) namesIn(a, out); if (e.target.kind !== 'name') namesIn(e.target, out); break;
    case 'member': namesIn(e.object, out); break;
    default: break;
  }
  return out;
}

/** True when the expression calls an aggregate function. */
export function hasAggregate(e: Expr | MissingArg): boolean {
  switch (e.kind) {
    case 'call': return (e.target.kind === 'name' && AGGREGATES.has(e.target.name.toLowerCase())) || e.args.some(hasAggregate);
    case 'binary': return hasAggregate(e.left) || hasAggregate(e.right);
    case 'unary': return hasAggregate(e.operand);
    default: return false;
  }
}

function arg(a: Expr | MissingArg | undefined, env: EvalEnv): VBValue | undefined {
  return a === undefined || a.kind === 'missing' ? undefined : evaluate(a, env);
}

function callBuiltin(name: string, args: VBValue[]): VBValue {
  const b = BUILTINS.get(name.toLowerCase());
  if (!b) throw new NameError(name);
  const r = b.fn(args, ctx);
  if (r instanceof Promise) throw new Error(`${name} cannot be used in a report`);
  return r;
}

/** Evaluates `e` in `env`. Throws on errors (the engine shows #Error / #Name?). */
export function evaluate(e: Expr, env: EvalEnv): VBValue {
  switch (e.kind) {
    case 'number': return e.value;
    case 'string': return e.value;
    case 'bool': return e.value;
    case 'date': {
      const d = parseDate(e.text, localeDateParser('en-US'));
      if (!d) throw new Error('Bad date');
      return d;
    }
    case 'name': {
      const v = env.name(e.name);
      if (v !== undefined) return v;
      const c = CONSTANTS.get(e.name.toLowerCase());
      if (c !== undefined) return c;
      const b = BUILTINS.get(e.name.toLowerCase());
      if (b && b.minArgs === 0) return callBuiltin(e.name, []);
      throw new NameError(e.name);
    }
    case 'binary': return binaryOp(e.op, evaluate(e.left, env), evaluate(e.right, env));
    case 'unary': return unaryOp(e.op, evaluate(e.operand, env));
    case 'call': {
      if (e.target.kind !== 'name') throw new Error('Unsupported expression');
      const fn = e.target.name.toLowerCase();
      if (AGGREGATES.has(fn)) {
        const a = e.args[0];
        if (!a || a.kind === 'missing') throw new Error(`${e.target.name} needs an argument`);
        return env.aggregate(fn, a.kind === 'string' && a.value === STAR && fn === 'count' ? STAR : a);
      }
      if (fn === 'iif') {
        const c = arg(e.args[0], env);
        return arg(c !== undefined && !(c instanceof NullT) && truthy(c) ? e.args[1] : e.args[2], env) ?? Null;
      }
      if (fn === 'nz') {
        const v = arg(e.args[0], env) ?? Null;
        if (!(v instanceof NullT)) return v;
        return arg(e.args[1], env) ?? Empty;
      }
      // a name that is a field followed by (...) is an error, not an array
      const argv = e.args.map(a => arg(a, env));
      while (argv.length && argv[argv.length - 1] === undefined) argv.pop();
      return callBuiltin(e.target.name, argv as VBValue[]);
    }
    default: throw new Error('Unsupported expression');
  }
}
