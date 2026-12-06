// The report engine: sorts the records by the Sorting and Grouping levels (then OrderBy), breaks them into groups, and lays
// the bands (report header, page header, group headers, detail, group footers, page footer, report footer) out onto pages
// as positioned primitives (text, lines, rectangles, images) in twips on the paper. The preview draws them, the PDF
// writer writes them, tests read them.
//
// - Can Grow / Can Shrink text boxes: their text is wrapped with the standard font metrics (textMetrics.ts); controls
//   below a growing (or shrinking) one move with it and the section grows (shrinks) when allowed.
// - A Page Break control breaks the page before its band (top half of the section) or after it (bottom half).
// - Keep Together (group: Whole Group / With First Detail) moves a group that does not fit on the rest of a page to the
//   next one when it would fit there; sections are never split. Force New Page before / after; Repeat Section.
// - [Page] and [Pages]: the report is laid out twice when any control reads Pages (the first pass counts the pages).
// - Aggregates (Sum, Count, Avg, Min, Max, First, Last) run over the rows of the band's group: a group header or footer's
//   group, the report header/footer's whole report, the detail's innermost group.
// - Running Sum (Over Group / Over All), Hide Duplicates.
//
// Event code (Format/Print/NoData/Page) is not run by the engine itself: `hooks` is the seam the VBA side plugs into.

import type { FontValue } from '@vb/model/types';
import type { Expr } from '@vb/lang/ast';
import { formatValue, generalDateText } from '@vb/lang/builtins/format';
import { binaryOp } from '@vb/lang/interp/operators';
import { Null, NullT, VBDecimal, isDate, toNumber, toStr, type VBValue } from '@vb/lang/values';
import type { FieldDef } from '../schema/types';
import type { FormPropValue } from '../forms/formModel';
import { boundField } from '../forms/formModel';
import { AGGREGATES, NameError, evaluate, namesIn, parseReportExpr, type EvalEnv } from './expr';
import {
  PAPER, REPORT_FONT, groupFooterId, groupHeaderId, rprop, type GroupLevel, type ReportControl, type ReportDef, type ReportSection,
} from './reportModel';
import { fitText, lineHeight, wrapText } from './textMetrics';

// -- output -------------------------------------------------------------------------------------------------------------

export type TextAlign = 'left' | 'center' | 'right';

export type Prim =
  | { k: 'text'; x: number; y: number; w: number; h: number; lines: string[]; font: FontValue; color: number; align: TextAlign; lineHeight: number }
  | { k: 'line'; x1: number; y1: number; x2: number; y2: number; color: number; width: number }
  | { k: 'rect'; x: number; y: number; w: number; h: number; fill: number | null; stroke: number | null; width: number }
  | { k: 'image'; x: number; y: number; w: number; h: number; src: string; sizeMode: string };

export interface ReportPage {
  /** 1-based. */
  number: number;
  /** The paper as laid out (landscape: wider than high), twips. */
  width: number;
  height: number;
  prims: Prim[];
}

export interface ReportLayout {
  pages: ReportPage[];
  /** The record source had no records. */
  noData: boolean;
  paperSize: number;
  orientation: 'portrait' | 'landscape';
}

// -- input --------------------------------------------------------------------------------------------------------------

export interface ReportColumn {
  name: string;
  /** The field (or the look of a query column) it comes from: Format, Decimal Places, type. */
  field?: FieldDef;
}

export interface ReportData {
  columns: ReportColumn[];
  /** VB values (dates as Date, Yes/No as Boolean ...), one array per record in column order. */
  rows: VBValue[][];
}

/** A band about to be laid out (Format) or drawn (Print), as the report's event code sees it. */
export interface BandEvent {
  sectionId: string;
  /** The page it goes on, and the page count (0 in the first pass of a report that reads [Pages]). */
  page: number;
  pages: number;
  /** The current record (column order), or null. */
  row: VBValue[] | null;
  /** The value of a control of the report or a field of the current record (undefined: no such name). */
  value(name: string): VBValue | undefined;
}

type HookResult = boolean | void | Promise<boolean | void>;

/**
 * The seam for report events (the VBA side): Format of a band (false: the band is skipped), Print (false: the band
 * keeps its space but is not drawn), NoData (true: cancel), Page (a page is complete). A hook may return a Promise:
 * `layoutReportAsync` waits for it (`layoutReport` does not).
 */
export interface ReportHooks {
  format?(e: BandEvent): HookResult;
  print?(e: BandEvent): HookResult;
  noData?(): HookResult;
  page?(e: { page: number; pages: number }): void | Promise<void>;
}

/** Properties the event code changed while the report is laid out (Me!Ctl.Visible, .Caption, Me.Section(n).Visible ...). */
export interface LiveProps {
  /** By control id: prop name → value (Visible, Caption, Value, ForeColor, BackColor, BackStyle, Font ...). */
  controls: Map<string, Record<string, FormPropValue>>;
  /** By section id. */
  sections: Map<string, { visible?: boolean; height?: number }>;
}

export const newLiveProps = (): LiveProps => ({ controls: new Map(), sections: new Map() });

export interface LayoutOptions {
  hooks?: ReportHooks;
  locale?: string;
  /** Changes made by event code; read for every band. */
  live?: LiveProps;
}

type Req = { t: 'format' | 'print'; e: BandEvent } | { t: 'page'; page: number; pages: number } | { t: 'noData' };

// -- helpers ------------------------------------------------------------------------------------------------------------

const lc = (s: string) => s.toLowerCase();
const PAD_X = 30;
const PAD_Y = 15;
const CHECK = 180;

function isNull(v: VBValue): boolean { return v instanceof NullT || v === undefined; }

/** Sort order of two values (Null first, text without case, dates and numbers by value). */
export function compareValues(a: VBValue, b: VBValue): number {
  const an = isNull(a), bn = isNull(b);
  if (an || bn) return an === bn ? 0 : an ? -1 : 1;
  if (typeof a === 'string' && typeof b === 'string') return a.localeCompare(b, 'en', { sensitivity: 'base', numeric: false });
  if (typeof a === 'string' || typeof b === 'string') return toStr(a).localeCompare(toStr(b), 'en', { sensitivity: 'base' });
  try {
    const x = isDate(a) ? a.serial : toNumber(a), y = isDate(b) ? b.serial : toNumber(b);
    return x < y ? -1 : x > y ? 1 : 0;
  } catch {
    return 0;
  }
}

function serialOf(v: VBValue): number | null {
  if (isDate(v)) return v.serial;
  if (typeof v === 'number') return v;
  return null;
}

/** The value a row is grouped by at a level (Group On, Group Interval). */
export function groupKey(v: VBValue, g: GroupLevel): VBValue {
  if (isNull(v)) return Null;
  const n = Math.max(1, g.groupInterval);
  switch (g.groupOn) {
    case 'each': return typeof v === 'string' ? v.toLowerCase() : v;
    case 'prefix': return toStr(v).slice(0, n).toLowerCase();
    case 'interval': { const x = toNumber(v); return Math.floor(x / n) * n; }
    default: {
      const s = serialOf(v);
      if (s === null) return toStr(v);
      const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(s) * 86400000);
      const y = d.getUTCFullYear(), m = d.getUTCMonth();
      switch (g.groupOn) {
        case 'year': return Math.floor(y / n) * n;
        case 'qtr': return Math.floor((y * 4 + Math.floor(m / 3)) / n);
        case 'month': return Math.floor((y * 12 + m) / n);
        case 'week': return Math.floor((Math.floor(s) - 1) / 7 / n);   // weeks start on Sunday (serial 1 = Sunday 1899-12-31)
        case 'day': return Math.floor(Math.floor(s) / n);
        case 'hour': return Math.floor(Math.floor(s * 24 + 1e-9) / n);
        case 'minute': return Math.floor(Math.floor(s * 1440 + 1e-9) / n);
        default: return v;
      }
    }
  }
}

/** Text of a value through a Format (and Decimal Places), as a text box shows it. */
export function formatText(v: VBValue, fmt: string, decimalPlaces: unknown, locale = 'en-US'): string {
  if (isNull(v)) return '';
  if (typeof v === 'string' && !fmt) return v;
  let f = (fmt ?? '').trim();
  const dp = typeof decimalPlaces === 'number' ? decimalPlaces : null;
  if (dp !== null && typeof v === 'number' && ['fixed', 'standard', 'currency', 'percent', ''].includes(f.toLowerCase())) {
    const d = dp > 0 ? `.${'0'.repeat(dp)}` : '';
    f = ({ fixed: `0${d}`, standard: `#,##0${d}`, currency: `$#,##0${d};($#,##0${d})`, percent: `0${d}%`, '': `0${d}` } as Record<string, string>)[f.toLowerCase()];
  }
  if (!f) {
    if (isDate(v)) return generalDateText(v.serial, locale);
    if (typeof v === 'boolean') return v ? '-1' : '0';
    if (typeof v === 'number') return toStr(Math.round(v * 1e10) / 1e10);
    return toStr(v);
  }
  try {
    return formatValue(v, f, locale);
  } catch {
    return toStr(v);
  }
}

// -- band instances -----------------------------------------------------------------------------------------------------

interface Scope { rows: number[] }

interface Band {
  section: ReportSection;
  /** The current record (index into the sorted rows), -1 for none. */
  row: number;
  scope: Scope;
  /** A group header: the level it starts. */
  startLevel?: number;
  /** A group header: the index of the band after the group's last band (Keep Together). */
  groupEnd?: number;
  /** Index of the first detail band of the group (Keep Together: With First Detail). */
  firstDetail?: number;
}

/** A band whose geometry is worked out. */
interface Measured {
  height: number;
  items: { c: ReportControl; top: number; height: number; lines?: string[]; value?: VBValue; checked?: boolean }[];
}

/** Lays a report out with hooks that answer at once (a Promise from a hook counts as no answer). */
export function layoutReport(def: ReportDef, data: ReportData, opts: LayoutOptions = {}): ReportLayout {
  const hooks = opts.hooks ?? {};
  const gen = layoutGen(def, data, opts);
  let r = gen.next();
  while (!r.done) {
    const v = answer(hooks, r.value);
    r = gen.next(v instanceof Promise ? undefined : v);
  }
  return r.value;
}

/** Lays a report out, waiting for the event code of each hook (VBA runs asynchronously). */
export async function layoutReportAsync(def: ReportDef, data: ReportData, opts: LayoutOptions = {}): Promise<ReportLayout> {
  const hooks = opts.hooks ?? {};
  const gen = layoutGen(def, data, opts);
  let r = gen.next();
  while (!r.done) r = gen.next(await answer(hooks, r.value));
  return r.value;
}

function answer(h: ReportHooks, q: Req): HookResult {
  switch (q.t) {
    case 'format': return h.format?.(q.e);
    case 'print': return h.print?.(q.e);
    case 'noData': return h.noData?.();
    case 'page': return h.page?.({ page: q.page, pages: q.pages });
  }
}

function* layoutGen(def: ReportDef, data: ReportData, opts: LayoutOptions): Generator<Req, ReportLayout, boolean | void | undefined> {
  const locale = opts.locale ?? 'en-US';
  const live = opts.live ?? newLiveProps();
  /** A control's prop as event code left it, else stored, else the report default. */
  const cp = <T extends FormPropValue>(c: ReportControl, name: string): T => {
    const o = live.controls.get(c.id);
    return (o && name in o ? o[name] : rprop<T>(c, name)) as T;
  };
  const shown = (s: ReportSection) => s.enabled && (live.sections.get(s.id)?.visible ?? s.visible);
  const p = def.props.page;
  const paper = PAPER[p.paperSize] ?? PAPER[1];
  const landscape = p.orientation === 'landscape';
  const pageW = landscape ? paper.height : paper.width, pageH = landscape ? paper.width : paper.height;
  const base = { paperSize: PAPER[p.paperSize] ? p.paperSize : 1, orientation: p.orientation };

  const colIndex = new Map(data.columns.map((c, i) => [lc(c.name), i]));
  const colField = new Map(data.columns.map(c => [lc(c.name), c.field]));
  const controlsByName = new Map(def.controls.map(c => [lc(c.name), c]));
  const sectionById = new Map(def.sections.map(s => [s.id, s]));
  const G = def.groups.length;

  if (!data.rows.length && (yield { t: 'noData' })) return { pages: [], noData: true, ...base };

  // the value of a field / expression over one row, for sorting and grouping
  const rowEnv = (row: VBValue[]): EvalEnv => ({
    name: n => { const i = colIndex.get(lc(n)); return i === undefined ? undefined : row[i]; },
    aggregate: () => { throw new Error('An aggregate cannot sort or group'); },
  });
  const sourceValue = (src: string, row: VBValue[]): VBValue => {
    const s = src.trim();
    try {
      if (s.startsWith('=')) return evaluate(parseReportExpr(s.slice(1)), rowEnv(row));
      const i = colIndex.get(lc(s.replace(/^\[(.*)\]$/, '$1')));
      return i === undefined ? Null : row[i];
    } catch {
      return Null;
    }
  };

  // sort: grouping levels, then OrderBy
  const order: { expr: string; desc: boolean }[] = [];
  for (const g of def.groups) if (g.controlSource.trim()) order.push({ expr: g.controlSource, desc: g.descending });
  if (def.props.OrderByOn && def.props.OrderBy.trim()) {
    for (const part of splitList(def.props.OrderBy)) {
      const m = /^(.*?)(?:\s+(ASC|DESC))?$/i.exec(part.trim())!;
      order.push({ expr: m[1], desc: /desc/i.test(m[2] ?? '') });
    }
  }
  const sortVals = data.rows.map(r => order.map(o => sourceValue(o.expr, r)));
  const idx = data.rows.map((_, i) => i);
  idx.sort((a, b) => {
    for (let k = 0; k < order.length; k++) {
      const c = compareValues(sortVals[a][k], sortVals[b][k]);
      if (c) return order[k].desc ? -c : c;
    }
    return a - b;
  });
  const rows = idx.map(i => data.rows[i]);
  const keys = idx.map(i => def.groups.map((g, L) => groupKey(sortVals[i][L] ?? Null, g)));
  const all: Scope = { rows: rows.map((_, i) => i) };

  // band instances
  const bands: Band[] = [];
  const push = (id: string, row: number, scope: Scope, extra: Partial<Band> = {}) => {
    const s = sectionById.get(id);
    if (s) bands.push({ section: s, row, scope, ...extra });
  };
  push('reportHeader', rows.length ? 0 : -1, all);
  const groupScopes: Scope[] = [];
  const headerAt: number[] = [];
  const closeGroups = (fromLevel: number, lastRow: number) => {
    for (let L = G - 1; L >= fromLevel; L--) {
      push(groupFooterId(L), lastRow, groupScopes[L]);
      const h = headerAt[L];
      if (h !== undefined && bands[h]) bands[h].groupEnd = bands.length;
    }
  };
  for (let r = 0; r < rows.length; r++) {
    let k = G;
    if (r === 0) k = 0;
    else for (let L = 0; L < G; L++) if (compareValues(keys[r][L], keys[r - 1][L]) !== 0) { k = L; break; }
    if (r > 0 && k < G) closeGroups(k, r - 1);
    for (let L = k; L < G; L++) {
      const scope: Scope = { rows: [] };
      groupScopes[L] = scope;
      headerAt[L] = bands.length;
      push(groupHeaderId(L), r, scope, { startLevel: L });
      if (bands.length === headerAt[L]) bands.push({ section: sectionById.get(groupHeaderId(L))!, row: r, scope, startLevel: L });
    }
    for (let L = 0; L < G; L++) groupScopes[L].rows.push(r);
    const detailIndex = bands.length;
    push('detail', r, G ? groupScopes[G - 1] : all);
    for (let L = 0; L < G; L++) { const h = bands[headerAt[L]]; if (h.firstDetail === undefined) h.firstDetail = detailIndex; }
  }
  if (rows.length) closeGroups(0, rows.length - 1);
  push('reportFooter', rows.length - 1, all);

  // which controls read [Pages]
  const sourceOf = (c: ReportControl): string => (typeof c.props.ControlSource === 'string' ? c.props.ControlSource : '');
  const readsPages = def.controls.some(c => {
    const s = sourceOf(c);
    if (!s.startsWith('=')) return false;
    try { return namesIn(parseReportExpr(s.slice(1))).has('pages'); } catch { return false; }
  });

  function* run(totalPages: number): Generator<Req, ReportPage[], boolean | void | undefined> {
    const pages: ReportPage[] = [];
    const running = new Map<string, number>();
    const lastShown = new Map<string, string>();
    let page: ReportPage | null = null;
    let y = 0;
    let contentOnPage = false;
    let needNewPage = false;
    let pageHasRH = false, pageHasRF = false;
    const openHeaders: (Band | null)[] = new Array(G).fill(null);

    const ph = sectionById.get('pageHeader')!;
    const pf = sectionById.get('pageFooter')!;
    const pfH = shown(pf) ? pf.height : 0;
    const top = p.marginTop, limit = () => pageH - p.marginBottom - pfH;

    // -- evaluation --
    const evalControl = (c: ReportControl, band: Band, dry: boolean, guard: Set<string>): VBValue => {
      if (c.type === 'Label') return Null;
      const src = sourceOf(c);
      const set = live.controls.get(c.id);
      let v: VBValue;
      if (set && 'Value' in set && !src.trim().startsWith('=')) v = set.Value as VBValue;
      else if (!src.trim()) v = Null;
      else if (src.trim().startsWith('=')) {
        if (guard.has(c.id)) return Null;
        guard.add(c.id);
        try {
          v = evaluate(parseReportExpr(src.trim().slice(1)), env(band, dry, guard));
        } catch (e) {
          v = e instanceof NameError ? '#Name?' : '#Error';
        } finally {
          guard.delete(c.id);
        }
      } else {
        const i = colIndex.get(lc(boundField(c as never) ?? ''));
        v = i === undefined ? '#Name?' : band.row >= 0 ? rows[band.row][i] : Null;
      }
      const rs = rprop<string>(c, 'RunningSum');
      if (rs === 'group' || rs === 'all') {
        let n = 0;
        try { n = isNull(v) ? 0 : toNumber(v); } catch { return '#Error'; }
        const total = (running.get(c.id) ?? 0) + n;
        if (!dry) running.set(c.id, total);
        return total;
      }
      return v;
    };

    const env = (band: Band, dry: boolean, guard: Set<string>): EvalEnv => ({
      name: n => {
        const key = lc(n);
        if (key === 'page') return page?.number ?? 1;
        if (key === 'pages') return totalPages;
        const c = controlsByName.get(key);
        if (c && c.type !== 'Label') {
          const src = sourceOf(c).trim();
          const isField = !src.startsWith('=') && colIndex.has(lc(boundField(c as never) ?? ''));
          if (!isField || lc(boundField(c as never) ?? '') !== key) {
            if (c.section === band.section.id) return evalControl(c, band, true, guard);
            const s = sectionById.get(c.section);
            if (s && (s.kind === 'reportHeader' || s.kind === 'reportFooter')) return evalControl(c, { ...band, section: s, scope: all }, true, guard);
            if (s && (s.kind === 'groupHeader' || s.kind === 'groupFooter') && band.row >= 0) {
              const L = s.level!;
              const scope = { rows: all.rows.filter(r => compareValues(keys[r][L], keys[band.row][L]) === 0 && keys[r].slice(0, L).every((k, j) => compareValues(k, keys[band.row][j]) === 0)) };
              return evalControl(c, { ...band, section: s, scope }, true, guard);
            }
            return evalControl(c, band, true, guard);
          }
        }
        const i = colIndex.get(key);
        if (i !== undefined) return band.row >= 0 ? rows[band.row][i] : Null;
        return undefined;
      },
      aggregate: (fn, arg) => aggregate(fn, arg, band.scope),
    });

    const aggregate = (fn: string, arg: Expr | '*', scope: Scope): VBValue => {
      if (!AGGREGATES.has(fn)) throw new Error(fn);
      if (arg === '*') return scope.rows.length;
      const vals: VBValue[] = [];
      for (const r of scope.rows) {
        const v = evaluate(arg, rowEnv(rows[r]));
        if (!isNull(v)) vals.push(v);
      }
      switch (fn) {
        case 'count': return vals.length;
        case 'first': return vals[0] ?? Null;
        case 'last': return vals[vals.length - 1] ?? Null;
        case 'sum': case 'avg': {
          if (!vals.length) return Null;
          let s = 0;
          for (const v of vals) s += v instanceof VBDecimal ? toNumber(v) : toNumber(v);
          s = Math.round(s * 1e8) / 1e8;
          return fn === 'sum' ? s : s / vals.length;
        }
        case 'min': case 'max': {
          if (!vals.length) return Null;
          let best = vals[0];
          for (const v of vals.slice(1)) {
            const less = binaryOp('<', v, best) === true;
            if (fn === 'min' ? less : !less && binaryOp('>', v, best) === true) best = v;
          }
          return best;
        }
      }
      return Null;
    };

    // -- measuring a band --
    const measure = (band: Band, dry: boolean): Measured => {
      const sec = band.section;
      const guard = new Set<string>();
      const items: Measured['items'] = [];
      const list = def.controls.filter(c => c.section === sec.id && cp<boolean>(c, 'Visible') !== false);
      let maxOldBottom = 0;
      for (const c of list) {
        maxOldBottom = Math.max(maxOldBottom, c.top + c.height);
        if (c.type === 'Line' || c.type === 'Rectangle' || c.type === 'Image' || c.type === 'PageBreak' || c.type === 'Subform') {
          items.push({ c, top: c.top, height: c.height });
          continue;
        }
        const font = (cp<FontValue>(c, 'Font') ?? REPORT_FONT) as FontValue;
        const lh = lineHeight(font);
        if (c.type === 'CheckBox' || c.type === 'OptionButton' || c.type === 'ToggleButton') {
          const v = evalControl(c, band, dry, guard);
          let on = false;
          try { on = !isNull(v) && toNumber(v) !== 0; } catch { on = false; }
          items.push({ c, top: c.top, height: c.height, checked: on, value: v });
          continue;
        }
        let text: string;
        let value: VBValue = Null;
        if (c.type === 'Label' || c.type === 'CommandButton') text = String(cp<string>(c, 'Caption') ?? '');
        else {
          value = evalControl(c, band, dry, guard);
          if (typeof value === 'string' && (value === '#Error' || value === '#Name?')) text = value;
          else {
            let fmt = String(rprop<string>(c, 'Format') ?? '');
            let dp: unknown = rprop(c, 'DecimalPlaces');
            const bf = boundField(c as never);
            const field = bf ? colField.get(lc(bf)) : undefined;
            if (!fmt && field) {
              fmt = field.format ?? (field.type === 'currency' ? 'Currency' : field.type === 'yesno' ? 'Yes/No' : '');
              if (dp === 'Auto' && typeof field.decimalPlaces === 'number') dp = field.decimalPlaces;
            }
            text = formatText(value, fmt, dp, locale);
          }
          if (sec.kind === 'detail' && rprop<boolean>(c, 'HideDuplicates')) {
            const prev = lastShown.get(c.id);
            if (!dry) lastShown.set(c.id, text);
            if (prev === text) text = '';
          }
        }
        const inner = Math.max(0, c.width - 2 * PAD_X);
        let lines: string[];
        let height = c.height;
        if (rprop<boolean>(c, 'CanShrink') && text === '') { lines = []; height = 0; }
        else if (rprop<boolean>(c, 'CanGrow')) {
          lines = wrapText(text, inner, font);
          height = Math.max(c.height, lines.length * lh + 2 * PAD_Y);
        } else {
          const fit = Math.max(1, Math.floor((c.height - 2 * PAD_Y + 2) / lh));
          lines = wrapText(text, inner, font);
          if (lines.length > fit) lines = lines.slice(0, fit);
          if (lines.length === 1) lines = [fitText(lines[0], inner, font)];
        }
        items.push({ c, top: c.top, height, lines, value });
      }
      // controls below a control that grew or shrank move with it
      const sorted = [...items].sort((a, b) => a.c.top - b.c.top);
      const shift = new Map<ReportControl, number>();
      for (const it of sorted) {
        let s = 0;
        for (const o of sorted) {
          if (o === it) break;
          if (o.c.top + o.c.height <= it.c.top) s = Math.max(s, (shift.get(o.c) ?? 0) + (o.height - o.c.height));
        }
        shift.set(it.c, s);
        it.top = it.c.top + s;
      }
      let newBottom = 0;
      for (const it of items) newBottom = Math.max(newBottom, it.top + it.height);
      let height = sec.height;
      const delta = newBottom - maxOldBottom;
      const grows = sec.canGrow || list.some(c => rprop<boolean>(c, 'CanGrow'));
      if (delta > 0 && grows) height = sec.height + delta;
      if (delta < 0 && sec.canShrink) height = Math.max(0, sec.height + delta);
      return { height, items };
    };

    // -- drawing --
    const draw = (m: Measured, band: Band, at: number) => {
      const x0 = p.marginLeft;
      const sec = band.section;
      if (sec.backColor !== 0xffffff && sec.backColor >= 0 && m.height > 0) {
        page!.prims.push({ k: 'rect', x: x0, y: at, w: def.props.Width, h: m.height, fill: sec.backColor, stroke: null, width: 0 });
      }
      for (const it of m.items) {
        const c = it.c;
        const x = x0 + c.left, yy = at + it.top;
        if (c.type === 'Line') {
          const slant = rprop<boolean>(c, 'LineSlant');
          page!.prims.push({
            k: 'line', x1: x, y1: slant ? yy + c.height : yy, x2: x + c.width, y2: slant ? yy : yy + c.height,
            color: num(rprop(c, 'BorderColor'), 0), width: Math.max(15, num(rprop(c, 'BorderWidth'), 0) * 15),
          });
          continue;
        }
        if (c.type === 'Rectangle') {
          const back = rprop<string>(c, 'BackStyle') === 'normal' ? num(rprop(c, 'BackColor'), 0xffffff) : null;
          const border = rprop<string>(c, 'BorderStyle') !== 'transparent' ? num(rprop(c, 'BorderColor'), 0) : null;
          page!.prims.push({ k: 'rect', x, y: yy, w: c.width, h: c.height, fill: back, stroke: border, width: Math.max(15, num(rprop(c, 'BorderWidth'), 0) * 15) });
          continue;
        }
        if (c.type === 'Image') {
          const src = String(rprop<string>(c, 'Picture') ?? '');
          if (src) page!.prims.push({ k: 'image', x, y: yy, w: c.width, h: c.height, src, sizeMode: String(rprop(c, 'SizeMode') ?? 'clip') });
          continue;
        }
        if (c.type === 'PageBreak' || c.type === 'Subform') continue;
        if (it.checked !== undefined) {
          const s = Math.min(CHECK, c.height, c.width);
          page!.prims.push({ k: 'rect', x, y: yy, w: s, h: s, fill: null, stroke: 0, width: 15 });
          if (it.checked) {
            page!.prims.push({ k: 'line', x1: x + 30, y1: yy + 30, x2: x + s - 30, y2: yy + s - 30, color: 0, width: 20 });
            page!.prims.push({ k: 'line', x1: x + s - 30, y1: yy + 30, x2: x + 30, y2: yy + s - 30, color: 0, width: 20 });
          }
          continue;
        }
        if (it.height <= 0) continue;
        const back = cp<string>(c, 'BackStyle') === 'normal' ? num(cp(c, 'BackColor'), 0xffffff) : null;
        const border = cp<string>(c, 'BorderStyle') && cp<string>(c, 'BorderStyle') !== 'transparent' ? num(cp(c, 'BorderColor'), 0) : null;
        if (back !== null || border !== null) page!.prims.push({ k: 'rect', x, y: yy, w: c.width, h: it.height, fill: back, stroke: border, width: 15 });
        const font = (cp<FontValue>(c, 'Font') ?? REPORT_FONT) as FontValue;
        let align = String(rprop<string>(c, 'TextAlign') ?? 'general') as TextAlign | 'general';
        if (align === 'general') {
          const v = it.value;
          align = typeof v === 'number' || isDate(v as VBValue) || v instanceof VBDecimal ? 'right' : 'left';
        }
        if (it.lines?.some(l => l !== '')) {
          page!.prims.push({
            k: 'text', x: x + PAD_X, y: yy + PAD_Y, w: Math.max(0, c.width - 2 * PAD_X), h: Math.max(0, it.height - 2 * PAD_Y), lines: it.lines,
            font, color: num(cp(c, 'ForeColor'), 0), align, lineHeight: lineHeight(font),
          });
        }
      }
    };

    // -- pages --
    const pageBandShown = (on: string): boolean =>
      on === 'all' || (on === 'notWithRH' && !pageHasRH) || (on === 'notWithRF' && !pageHasRF) || (on === 'notWithRHF' && !pageHasRH && !pageHasRF);
    const event = (band: Band): BandEvent => ({
      sectionId: band.section.id, page: page?.number ?? 1, pages: totalPages, row: band.row >= 0 ? rows[band.row] : null,
      value: n => env(band, true, new Set()).name(n),
    });
    function* finishPage(): Generator<Req, void, boolean | void | undefined> {
      if (!page) return;
      if (shown(pf) && pageBandShown(def.props.PageFooter)) {
        const band: Band = { section: pf, row: lastRow, scope: all };
        if ((yield { t: 'format', e: event(band) }) !== false && shown(pf)) {
          const m = measure(band, false);
          if ((yield { t: 'print', e: event(band) }) !== false) draw(m, band, pageH - p.marginBottom - pfH);
        }
      }
      yield { t: 'page', page: page.number, pages: totalPages };
    }
    let lastRow = rows.length ? 0 : -1;
    function* startPage(withPageHeader: boolean): Generator<Req, void, boolean | void | undefined> {
      yield* finishPage();
      page = { number: pages.length + 1, width: pageW, height: pageH, prims: [] };
      pages.push(page);
      y = top;
      contentOnPage = false;
      pageHasRH = false;
      pageHasRF = false;
      if (withPageHeader) yield* placePageHeader();
      // a group continuing on this page: its header again where Repeat Section is on
      for (const h of openHeaders) {
        if (h && h.section.repeatSection && shown(h.section)) {
          const m = measure(h, true);
          draw(m, h, y);
          y += m.height;
        }
      }
    }
    function* placePageHeader(): Generator<Req, void, boolean | void | undefined> {
      if (!page || !shown(ph) || !pageBandShown(def.props.PageHeader)) return;
      const band: Band = { section: ph, row: lastRow, scope: all };
      if ((yield { t: 'format', e: event(band) }) === false || !shown(ph)) return;
      const m = measure(band, false);
      if ((yield { t: 'print', e: event(band) }) !== false) draw(m, band, y);
      y += m.height;
    }

    const heightOf = (from: number, to: number): number => {
      let h = 0;
      for (let i = from; i < to && i < bands.length; i++) {
        const b = bands[i];
        if (shown(b.section)) h += measure(b, true).height;
      }
      return h;
    };

    for (let i = 0; i < bands.length; i++) {
      const band = bands[i];
      const sec = band.section;
      if (band.row >= 0) lastRow = band.row;
      if (band.startLevel !== undefined) {
        // a new group: running sums over the group and hidden duplicates start again
        for (const c of def.controls) {
          const s = sectionById.get(c.section)!;
          const resetLevel = s.kind === 'detail' ? G - 1 : (s.kind === 'groupHeader' || s.kind === 'groupFooter') ? s.level! - 1 : -1;
          if (rprop<string>(c, 'RunningSum') === 'group' && resetLevel >= band.startLevel) running.delete(c.id);
          if (s.kind === 'detail') lastShown.delete(c.id);
        }
      }
      const isRH = sec.kind === 'reportHeader';
      if (shown(sec)) {
        if (!page) {
          page = null;
          yield* startPage(!isRH);
        }
        // a Page Break control: in the top half of its section it breaks before the band, else after it
        const breaks = def.controls.filter(c => c.type === 'PageBreak' && c.section === sec.id && cp<boolean>(c, 'Visible') !== false);
        const breakBefore = breaks.some(c => c.top * 2 < sec.height), breakAfter = breaks.some(c => c.top * 2 >= sec.height);
        if (needNewPage || ((sec.forceNewPage === 'before' || sec.forceNewPage === 'beforeAndAfter' || breakBefore) && contentOnPage)) {
          yield* startPage(true);
          needNewPage = false;
        }
        if ((yield { t: 'format', e: event(band) }) !== false && shown(sec)) {
          const m = measure(band, true);
          // Keep Together for a group: the whole group (or its header and first detail) on one page when it can be
          if (band.startLevel !== undefined && contentOnPage) {
            const g = def.groups[band.startLevel];
            const end = g.keepTogether === 'whole' ? band.groupEnd : g.keepTogether === 'first' ? (band.firstDetail ?? i) + 1 : undefined;
            if (end !== undefined) {
              const need = heightOf(i, end);
              const fresh = limit() - top - (ph.enabled ? ph.height : 0);
              if (y + need > limit() && need <= fresh) yield* startPage(true);
            }
          }
          if (y + m.height > limit() && contentOnPage) yield* startPage(true);
          const real = measure(band, false);
          if ((yield { t: 'print', e: event(band) }) !== false) draw(real, band, y);
          y += real.height;
          contentOnPage = true;
          if (isRH) { pageHasRH = true; yield* placePageHeader(); }
          if (sec.kind === 'reportFooter') pageHasRF = true;
          if (sec.forceNewPage === 'after' || sec.forceNewPage === 'beforeAndAfter' || breakAfter) needNewPage = true;
        }
      }
      if (band.startLevel !== undefined) openHeaders[band.startLevel] = band;
      if (sec.kind === 'groupFooter') openHeaders[sec.level!] = null;
      // a group without a footer closes where the next group (or the report footer) starts
      if (sec.kind === 'groupHeader') for (let L = band.startLevel! + 1; L < G; L++) openHeaders[L] = null;
    }
    if (!page) yield* startPage(true);
    yield* finishPage();
    return pages;
  }

  let pages = yield* run(0);
  if (readsPages) pages = yield* run(pages.length);
  return { pages, noData: rows.length === 0, ...base };
}

function num(v: unknown, dflt: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : dflt;
}

/** Splits 'A, [B C] DESC' at top-level commas. */
function splitList(s: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = '', inStr = false, inBr = false;
  for (const ch of s) {
    if (ch === '"' && !inBr) inStr = !inStr;
    else if (!inStr && ch === '[') inBr = true;
    else if (!inStr && ch === ']') inBr = false;
    else if (!inStr && !inBr && ch === '(') depth++;
    else if (!inStr && !inBr && ch === ')') depth--;
    if (ch === ',' && !depth && !inStr && !inBr) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}
