// What every VibeDB program has on top of VibeBasic's VBA: the classic database tool's constants (acForm, acDialog,
// acNewRec, dbFailOnError ...), and the functions code and expressions take for granted (Nz, the domain aggregates
// DLookup / DCount / DSum / DAvg / DMin / DMax / DFirst / DLast, SysCmd). The functions are a hidden standard module of
// VBA wrappers around the host object `VibeDBHost`, so they are ordinary Public Functions for modules, form modules,
// calculated controls and the Immediate window alike; a function a module of the database defines itself wins.

import { CANONICAL_NAMES, CONSTANTS } from '@vb/lang/builtins/util';
import { VBRuntimeError } from '@vb/lang/errors';
import { Null, type VBValue } from '@vb/lang/values';
import { fieldKind, toVB } from '@vb/run/data/dbValues';
import type { ModuleDef } from '@vb/model/types';
import { prepareJet, type JetContext } from './dao';

export const ACCESS_CONSTANTS: Record<string, number | string> = {
  // object types
  acDefault: -1, acTable: 0, acQuery: 1, acForm: 2, acReport: 3, acMacro: 4, acModule: 5,
  // OpenForm views, data modes, window modes
  acNormal: 0, acDesign: 1, acPreview: 2, acFormDS: 3, acViewNormal: 0, acViewDesign: 1, acViewPreview: 2,
  acFormPropertySettings: -1, acFormAdd: 0, acFormEdit: 1, acFormReadOnly: 2,
  acWindowNormal: 0, acHidden: 1, acIcon: 2, acDialog: 3,
  acAdd: 0, acEdit: 1, acReadOnly: 2,
  // Close
  acSavePrompt: 0, acSaveYes: 1, acSaveNo: 2,
  // GoToRecord
  acPrevious: 0, acNext: 1, acFirst: 2, acLast: 3, acGoTo: 4, acNewRec: 5,
  // FindRecord
  acAnywhere: 0, acEntire: 1, acStart: 2, acUp: 0, acDown: 1, acSearchAll: 2, acCurrent: -1, acAll: 0,
  // RunCommand
  acCmdSaveRecord: 97, acCmdUndo: 292, acCmdDeleteRecord: 223, acCmdRecordsGoToNew: 28, acCmdRefresh: 18, acCmdClose: 58,
  acCmdRecordsGoToNext: 27, acCmdRecordsGoToPrevious: 26, acCmdRecordsGoToFirst: 25, acCmdRecordsGoToLast: 24,
  acCmdRemoveFilterSort: 144, acCmdApplyFilterSort: 93, acCmdFind: 30, acCmdSelectRecord: 109,
  // SysCmd
  acSysCmdGetObjectState: 10, acObjStateOpen: 1, acObjStateDirty: 2, acObjStateNew: 4, acSysCmdAccessVer: 7,
  acSysCmdRuntime: 6, acSysCmdSetStatus: 4, acSysCmdClearStatus: 5,
  // Current view
  acCurViewDesign: 0, acCurViewFormBrowse: 1, acCurViewDatasheet: 2, acCurViewPreview: 5,
  // reports: sections, OutputTo
  acDetail: 0, acHeader: 1, acFooter: 2, acPageHeader: 3, acPageFooter: 4, acGroupLevel1Header: 5, acGroupLevel1Footer: 6,
  acGroupLevel2Header: 7, acGroupLevel2Footer: 8, acOutputTable: 0, acOutputQuery: 1, acOutputForm: 2, acOutputReport: 3, acOutputModule: 5,
  acFormatPDF: "PDF Format (*.pdf)", acFormatRTF: "Rich Text Format (*.rtf)", acFormatTXT: "MS-DOS Text (*.txt)", acFormatHTML: "HTML (*.html)",
  // event responses
  acDataErrContinue: 0, acDataErrDisplay: 1, acDataErrAdded: 2,
  // DAO
  dbFailOnError: 128, dbSeeChanges: 512, dbAppendOnly: 8, dbReadOnly: 4, dbDenyWrite: 1, dbInconsistent: 16, dbConsistent: 32,
  dbQSelect: 0, dbQCrosstab: 16, dbQDelete: 32, dbQUpdate: 48, dbQAppend: 64, dbQMakeTable: 80, dbQSetOperation: 128,
  dbGUID: 15, dbDecimal: 20, dbAutoIncrField: 16, dbRelationDontEnforce: 2, dbRelationUpdateCascade: 256,
  dbRelationDeleteCascade: 4096,
};

/** Adds the constants VibeBasic does not already know (its own vbYesNo, dbOpenDynaset ... stay as they are). */
function registerConstants(): void {
  for (const [k, v] of Object.entries(ACCESS_CONSTANTS)) {
    const l = k.toLowerCase();
    if (CONSTANTS.has(l)) continue;
    CONSTANTS.set(l, v);
    CANONICAL_NAMES.set(l, k);
  }
}
registerConstants();

export const BUILTINS_MODULE = 'VibeDB_Builtins';
/** The host object behind the wrappers (resolved by AccessSession). */
export const HOST_OBJECT = 'VibeDBHost';

const DOMAIN_FUNCTIONS = ['DLookup', 'DCount', 'DSum', 'DAvg', 'DMin', 'DMax', 'DFirst', 'DLast'];

const FUNCTIONS: Record<string, string> = {
  Nz: `Public Function Nz(Value As Variant, Optional ValueIfNull As Variant) As Variant
    If IsNull(Value) Or IsEmpty(Value) Then
        If IsMissing(ValueIfNull) Then Nz = "" Else Nz = ValueIfNull
    Else
        Nz = Value
    End If
End Function
`,
  SysCmd: `Public Function SysCmd(Action As Variant, Optional Argument2 As Variant, Optional Argument3 As Variant) As Variant
    Dim a2 As Variant, a3 As Variant
    If Not IsMissing(Argument2) Then a2 = Argument2
    If Not IsMissing(Argument3) Then a3 = Argument3
    SysCmd = ${HOST_OBJECT}.SysCmd(Action, a2, a3)
End Function
`,
  ...Object.fromEntries(DOMAIN_FUNCTIONS.map(f => [f, `Public Function ${f}(Expr As Variant, Domain As Variant, Optional Criteria As Variant) As Variant
    Dim c As Variant
    If Not IsMissing(Criteria) Then c = Criteria
    ${f} = ${HOST_OBJECT}.Domain("${f}", Expr, Domain, c)
End Function
`])),
};

/** The hidden module, without the functions `modules` define themselves (null when they define every one). */
export function builtinsModule(modules: readonly ModuleDef[]): ModuleDef | null {
  const own = (name: string) => modules.some(m => new RegExp(`^\\s*(public\\s+)?function\\s+${name}\\b`, 'im').test(m.code));
  const parts = Object.entries(FUNCTIONS).filter(([name]) => !own(name)).map(([, src]) => src);
  return parts.length ? { id: 'vdb:builtins', name: BUILTINS_MODULE, code: `Option Explicit\n\n${parts.join('\n')}` } : null;
}

const bracket = (s: string) => (/^\[.*\]$/.test(s.trim()) || /^\(/.test(s.trim()) ? s.trim() : `[${s.trim().replace(/]/g, ']]')}]`);

/** DLookup and friends: `expr` over the table or query `domain`, rows filtered by Jet `criteria`. */
export async function domainAggregate(ctx: JetContext, fn: string, expr: string, domain: string, criteria: string): Promise<VBValue> {
  const f = fn.toLowerCase();
  if (!expr.trim()) throw new VBRuntimeError(2471, 'The expression you entered as a query parameter produced this error: \'\'');
  if (!domain.trim()) throw new VBRuntimeError(3078, 'VibeDB cannot find the input table or query \'\'.');
  const agg: Record<string, string> = { dcount: 'Count', dsum: 'Sum', davg: 'Avg', dmin: 'Min', dmax: 'Max' };
  const sel = agg[f] ? `${agg[f]}(${expr})` : expr;
  const top = f === 'dlookup' || f === 'dfirst' ? 'TOP 1 ' : '';
  const jet = `SELECT ${top}${sel} AS vdbValue FROM ${bracket(domain)}${criteria.trim() ? ` WHERE ${criteria}` : ''}`;
  const p = await prepareJet(ctx, jet);
  if (p.params.length) throw new VBRuntimeError(2471, `The expression you entered as a query parameter produced this error: '${p.params[0]}'`);
  const r = await ctx.conn.query(p.t.sql, []);
  if (!r.rows.length) return f === 'dcount' ? 0 : Null;
  const row = f === 'dlast' ? r.rows[r.rows.length - 1] : r.rows[0];
  const v = row[0];
  const kind = fieldKind(r.types?.[0] ?? '');
  // an expression's column has no declared type: a stored date (Min of a Date/Time field) is still a date
  if (kind === 'variant' && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?$/.test(v)) return toVB(v, 'date');
  return toVB(v, kind);
}
