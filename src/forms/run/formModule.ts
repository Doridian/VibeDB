// The code a form runs with: its class module (FormDef.code, or the workspace's copy of it) and a hidden companion module
// with one function per calculated control (its `Me` is the same form), so the form's own module stays exactly what the
// code window shows (breakpoints, Edit and Continue). Both the run session (which compiles the
// modules when the program starts) and the form runtime (which calls the functions) use `prepareFormModule`.

import { boundField, calculatedExpr, formModuleName, type FormDef } from '../formModel';
import { calcFunction, calcFunctionName, compiles, planCalc, type Aggregate } from './calc';

export interface CalcInfo {
  /** The hidden function, or null when the expression does not compile (the control shows #Name?). */
  fn: string | null;
  aggregates: { index: number; agg: Aggregate }[];
}

export interface PreparedModule {
  name: string;
  source: string;
  /** The companion module with the calculated controls' functions ('' when there are none). */
  calcName: string;
  calcSource: string;
  /** By control id. */
  calcs: Map<string, CalcInfo>;
}

/** The companion module of a form module (`Form_X` → `VdbCalc_X`). */
export const CALC_PREFIX = 'VdbCalc_';
export const calcModuleName = (formName: string) => `${CALC_PREFIX}${formName}`;

export function prepareFormModule(formName: string, def: FormDef, code = def.code ?? ''): PreparedModule {
  const names = new Set<string>();
  for (const c of def.controls) {
    names.add(c.name);
    const f = boundField(c);
    if (f) names.add(f);
  }
  const calcs = new Map<string, CalcInfo>();
  let n = 0, agg = 0;
  const extra: string[] = [];
  for (const c of def.controls) {
    const expr = calculatedExpr(c);
    if (expr === null) continue;
    const plan = planCalc(expr, names, agg);
    const aggregates = plan.aggregates.map((a, i) => ({ index: agg + i, agg: a }));
    agg += plan.aggregates.length;
    const src = calcFunction(n, plan.vba);
    if (compiles(src)) {
      extra.push(src);
      calcs.set(c.id, { fn: calcFunctionName(n), aggregates });
    } else calcs.set(c.id, { fn: null, aggregates });
    n++;
  }
  return {
    name: formModuleName(formName), source: code, calcs,
    calcName: extra.length ? calcModuleName(formName) : '', calcSource: extra.length ? `Option Explicit\n\n${extra.join('\n')}` : '',
  };
}

/** Nz, which code and expressions of the classic tool take for granted; VibeBasic's VBA does not have it. */
export const ACCESS_HELPERS_MODULE = 'VibeDB_Builtins';
export const ACCESS_HELPERS_SOURCE = `Option Explicit

Public Function Nz(Value As Variant, Optional ValueIfNull As Variant) As Variant
    If IsNull(Value) Or IsEmpty(Value) Then
        If IsMissing(ValueIfNull) Then Nz = "" Else Nz = ValueIfNull
    Else
        Nz = Value
    End If
End Function
`;
