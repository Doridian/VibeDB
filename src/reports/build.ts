// Making a report from a few choices: what the Report Wizard, AutoReport (Columnar / Tabular) and the sample database use.
// Layouts: Stepped, Block, Outline and Align Left (tabular, with grouping levels), Columnar; three original styles.

import type { FontValue } from '@vb/model/types';
import type { FormControlType, FormPropValue } from '../forms/formModel';
import type { DataType } from '../schema/types';
import {
  defaultGroup, groupFooterId, groupHeaderId, newReport, printableWidth, reportSection, syncGroupSections,
  type GroupOn, type ReportControl, type ReportDef, type ReportSectionId,
} from './reportModel';
import { textWidth } from './textMetrics';

export interface BuildField {
  name: string;
  caption?: string;
  type?: DataType;
  format?: string;
  decimalPlaces?: number | 'auto';
  size?: number;
}

export type SummaryFn = 'sum' | 'avg' | 'min' | 'max';
export type ReportLayoutKind = 'stepped' | 'block' | 'outline' | 'alignLeft' | 'columnar' | 'tabular';
export type ReportStyle = 'plain' | 'corporate' | 'ledger';

export interface BuildGroup { field: BuildField; groupOn?: GroupOn; interval?: number }

export interface BuildOptions {
  title: string;
  recordSource: string;
  /** The detail fields (grouped fields are left out of the detail in grouped layouts). */
  fields: BuildField[];
  groups?: BuildGroup[];
  sorts?: { field: string; descending?: boolean }[];
  summary?: { field: string; fns: SummaryFn[] }[];
  /** Summary Only: the detail section is hidden. */
  summaryOnly?: boolean;
  /** Calculate percent of total for sums. */
  percent?: boolean;
  layout?: ReportLayoutKind;
  orientation?: 'portrait' | 'landscape';
  /** Adjust the field widths so all fields fit on a page. */
  fitWidth?: boolean;
  style?: ReportStyle;
}

interface Style {
  font: string;
  title: FontValue;
  label: FontValue;
  body: FontValue;
  group: FontValue;
  color: number;
  lineColor: number;
  /** Page header band fill (column captions on it, in white) or null. */
  band: number | null;
}

const f = (name: string, size: number, bold = false, italic = false): FontValue => ({ name, size, bold, italic, underline: false });

export const STYLES: Record<ReportStyle, { caption: string; style: Style }> = {
  plain: { caption: 'Plain', style: { font: 'Arial', title: f('Arial', 18, true), label: f('Arial', 9, true), body: f('Arial', 9), group: f('Arial', 10, true), color: 0, lineColor: 0, band: null } },
  corporate: { caption: 'Corporate', style: { font: 'Arial', title: f('Arial', 20, true), label: f('Arial', 9, true), body: f('Arial', 9), group: f('Arial', 11, true), color: 0x663300, lineColor: 0x663300, band: 0x663300 } },
  ledger: { caption: 'Ledger', style: { font: 'Times New Roman', title: f('Times New Roman', 20, true, true), label: f('Times New Roman', 10, true), body: f('Times New Roman', 10), group: f('Times New Roman', 11, true, true), color: 0x1f5f1f, lineColor: 0x1f5f1f, band: null } },
};

const FN_CAPTION: Record<SummaryFn, string> = { sum: 'Sum', avg: 'Avg', min: 'Min', max: 'Max' };
const br = (n: string) => `[${n.replace(/]/g, ']]')}]`;
const strLit = (s: string) => `"${s.replace(/"/g, '""')}"`;

const isNumeric = (t?: DataType) => t === 'number' || t === 'currency' || t === 'autonumber';

/** A natural column width for a field, twips. */
function naturalWidth(fd: BuildField, st: Style): number {
  const cap = textWidth(fd.caption || fd.name, st.label) + 120;
  let w: number;
  switch (fd.type) {
    case 'number': case 'autonumber': case 'currency': w = 1100; break;
    case 'datetime': w = 1200; break;
    case 'yesno': w = 700; break;
    case 'memo': w = 2880; break;
    default: w = Math.min(2880, Math.max(800, (fd.size ?? 30) * 70));
  }
  return Math.round(Math.max(w, Math.min(cap, 2400)));
}

class Builder {
  readonly def: ReportDef = newReport();
  private n = 0;
  private readonly names = new Set<string>();

  name(base: string): string {
    let n = base.replace(/[^A-Za-z0-9_]/g, '_') || 'Ctl';
    if (this.names.has(n.toLowerCase())) { let i = 1; while (this.names.has(`${n}${i}`.toLowerCase())) i++; n = `${n}${i}`; }
    this.names.add(n.toLowerCase());
    return n;
  }

  add(type: FormControlType, name: string, section: ReportSectionId, left: number, top: number, width: number, height: number, props: Record<string, FormPropValue> = {}): ReportControl {
    const c: ReportControl = { id: `r${++this.n}`, name: this.name(name), type, section, parentId: null, left, top, width, height, props };
    this.def.controls.push(c);
    return c;
  }

  line(section: ReportSectionId, left: number, top: number, width: number, color: number, weight = 1): void {
    this.add('Line', 'Line', section, left, top, width, 0, { BorderColor: color, BorderWidth: weight });
  }
}

function fieldFormat(fd: BuildField): Record<string, FormPropValue> {
  const out: Record<string, FormPropValue> = {};
  if (fd.format) out.Format = fd.format;
  else if (fd.type === 'currency') out.Format = 'Currency';
  if (typeof fd.decimalPlaces === 'number') out.DecimalPlaces = fd.decimalPlaces;
  return out;
}

/** The expression a group header shows for a grouping level's value. */
function groupValueSource(g: BuildGroup): string {
  const fn = br(g.field.name);
  switch (g.groupOn ?? 'each') {
    case 'prefix': return `=Left(${fn}, ${g.interval ?? 1})`;
    case 'year': return `=Year(${fn})`;
    case 'qtr': return `=Year(${fn}) & " Q" & DatePart("q", ${fn})`;
    case 'month': return `=Format(${fn}, "mmmm yyyy")`;
    case 'week': return `=Format(${fn}, "Short Date")`;
    case 'day': return `=Format(${fn}, "Short Date")`;
    case 'interval': return `=Int(${fn} / ${g.interval ?? 1}) * ${g.interval ?? 1}`;
    default: return g.field.name;
  }
}

/** Builds a report from the wizard's (or AutoReport's) choices. */
export function buildReport(o: BuildOptions): ReportDef {
  const b = new Builder();
  const def = b.def;
  const st = STYLES[o.style ?? 'plain'].style;
  const layout = o.layout ?? 'tabular';
  def.props.Caption = o.title;
  def.props.RecordSource = o.recordSource;
  def.props.page.orientation = o.orientation ?? 'portrait';
  const pageW = printableWidth(def.props.page);
  def.props.Width = pageW;
  const groups = layout === 'columnar' || layout === 'tabular' ? [] : (o.groups ?? []);

  def.groups = groups.map(g => ({ ...defaultGroup(g.field.name), groupOn: g.groupOn ?? 'each', groupInterval: g.interval ?? 1, groupFooter: false, keepTogether: 'first' as const }));
  if (o.sorts?.length) {
    def.props.OrderBy = o.sorts.map(s => `${br(s.field)}${s.descending ? ' DESC' : ''}`).join(', ');
    def.props.OrderByOn = true;
  }
  const summaries = (o.summary ?? []).filter(s => s.fns.length && o.fields.some(x => x.name === s.field));
  if (groups.length && summaries.length) def.groups.forEach(g => { g.groupFooter = true; });
  if (layout === 'block') def.groups.forEach(g => { g.groupHeader = false; });
  syncGroupSections(def);
  const sec = (id: string) => reportSection(def, id)!;

  // report header: the title
  const rh = sec('reportHeader');
  rh.enabled = true;
  sec('reportFooter').enabled = true;
  const titleH = Math.round(st.title.size * 20 * 1.6);
  b.add('Label', 'Title', 'reportHeader', 0, 60, pageW, titleH, { Caption: o.title, Font: st.title, ForeColor: st.color });
  rh.height = titleH + 180;
  if (st.band === null) b.line('reportHeader', 0, titleH + 100, pageW, st.lineColor, 2);

  // page footer: date and page numbers
  const pf = sec('pageFooter');
  pf.height = 480;
  b.line('pageFooter', 0, 60, pageW, st.lineColor);
  b.add('TextBox', 'PrintDate', 'pageFooter', 0, 120, 3600, 255, { ControlSource: '=Now()', Format: 'Long Date', Font: { ...st.body, size: 8 }, TextAlign: 'left' });
  b.add('TextBox', 'PageNumbers', 'pageFooter', pageW - 3600, 120, 3600, 255, { ControlSource: '="Page " & [Page] & " of " & [Pages]', Font: { ...st.body, size: 8 }, TextAlign: 'right' });

  if (layout === 'columnar') {
    buildColumnar(b, o, st, pageW);
    return def;
  }

  // columns: grouped fields first (stepped / block show them as columns), then the detail fields
  const stepped = layout === 'stepped' || layout === 'block';
  const groupCols = stepped ? groups.map(g => g.field) : [];
  const indent = layout === 'outline' ? 360 : 0;
  const detailStart = !stepped ? indent * groups.length : 0;
  const cols = [...groupCols, ...o.fields];
  let widths = cols.map(c => naturalWidth(c, st));
  const avail = pageW - detailStart;
  const total = widths.reduce((a, c) => a + c, 0);
  if ((o.fitWidth ?? true) && total > avail) widths = widths.map(w => Math.max(400, Math.floor(w * avail / total)));
  else if (total < avail && cols.length) {
    // spread the slack over text columns
    const textIdx = cols.map((c, i) => (isNumeric(c.type) || c.type === 'datetime' || c.type === 'yesno' ? -1 : i)).filter(i => i >= 0);
    if (textIdx.length) {
      const extra = Math.floor((avail - total) / textIdx.length);
      for (const i of textIdx) widths[i] = Math.min(widths[i] + extra, 4320);
    } else widths = widths.map(w => Math.min(Math.floor(w * avail / total), w * 2));
  }
  const xs: number[] = [];
  let x = detailStart;
  for (const w of widths) { xs.push(x); x += w; }
  const colOf = (name: string) => cols.findIndex(c => c.name === name);
  const right = Math.min(pageW, x);

  // column captions: in the page header (stepped, block, tabular) or the innermost group header (outline, align left)
  const ph = sec('pageHeader');
  const captionSection = !stepped && groups.length ? groupHeaderId(groups.length - 1) : 'pageHeader';
  const capTop = captionSection === 'pageHeader' ? 60 : 0;
  const labelFont = st.band !== null && captionSection === 'pageHeader' ? { ...st.label } : st.label;
  if (captionSection === 'pageHeader') {
    ph.height = 420;
    if (st.band !== null) b.add('Rectangle', 'HeaderBand', 'pageHeader', 0, 40, right, 300, { BackStyle: 'normal', BackColor: st.band, BorderStyle: 'transparent' });
  } else ph.height = 0;
  const captionY = captionSection === 'pageHeader' ? capTop : 0;
  const captionRows: { section: string; y: number }[] = [];
  if (captionSection === 'pageHeader') captionRows.push({ section: 'pageHeader', y: captionY });

  // group headers
  groups.forEach((g, L) => {
    const id = groupHeaderId(L);
    const s = sec(id);
    if (!s.enabled) return;
    const label = g.field.caption || g.field.name;
    const valueSrc = groupValueSource(g);
    const props = { ControlSource: valueSrc, Font: st.group, ForeColor: st.color, TextAlign: 'left', ...(valueSrc === g.field.name ? fieldFormat(g.field) : {}) };
    if (stepped) {
      const i = colOf(g.field.name);
      b.add('TextBox', g.field.name, id, xs[i], 60, Math.max(widths[i], pageW - xs[i]), 300, props);
      s.height = 400;
    } else {
      const gx = layout === 'outline' ? indent * L : 0;
      b.add('Label', `${g.field.name}_Label`, id, gx, 60, 1600, 300, { Caption: label, Font: st.group, ForeColor: st.color });
      b.add('TextBox', g.field.name, id, gx + 1640, 60, 3600, 300, props);
      s.height = 420;
      if (layout === 'alignLeft' || L < groups.length - 1) b.line(id, gx, 380, right - gx, st.lineColor);
      if (L === groups.length - 1) { captionRows.push({ section: id, y: 440 }); s.height = 440 + 360; }
    }
  });
  for (const row of captionRows) {
    o.fields.concat(stepped ? groupCols : []).forEach(fd => {
      const i = colOf(fd.name);
      const numeric = isNumeric(fd.type);
      b.add('Label', `${fd.name}_Label`, row.section, xs[i], row.y + 30, widths[i], 255, {
        Caption: fd.caption || fd.name, Font: labelFont, ForeColor: st.band !== null && row.section === 'pageHeader' ? 0xffffff : st.color,
        TextAlign: numeric ? 'right' : 'left',
      });
    });
    if (!(st.band !== null && row.section === 'pageHeader')) b.line(row.section, detailStart, row.y + 320, right - detailStart, st.lineColor);
  }

  // detail
  const det = sec('detail');
  det.height = 300;
  for (const fd of layout === 'block' ? [...groupCols, ...o.fields] : o.fields) {
    const i = colOf(fd.name);
    const memo = fd.type === 'memo';
    b.add(fd.type === 'yesno' ? 'CheckBox' : 'TextBox', fd.name, 'detail', fd.type === 'yesno' ? xs[i] + Math.max(0, widths[i] / 2 - 90) : xs[i], 30, fd.type === 'yesno' ? 180 : widths[i], fd.type === 'yesno' ? 180 : 255, {
      ControlSource: fd.name, Font: st.body, ...fieldFormat(fd), ...(memo ? { CanGrow: true } : {}),
      ...(layout === 'block' && groupCols.includes(fd) ? { HideDuplicates: true, Font: st.group } : {}),
    });
    if (memo) det.canGrow = true;
  }
  if (o.summaryOnly && groups.length) { det.visible = false; det.height = 0; }

  // group footers and the report footer: summaries
  const summaryRows = (id: string, scopeText: string | null, grand: boolean) => {
    const s = sec(id);
    let y = 60;
    if (scopeText !== null) {
      b.add('TextBox', 'SummaryCaption', id, detailStart, y, pageW - detailStart, 255, { ControlSource: scopeText, Font: { ...st.body, italic: true }, TextAlign: 'left' });
      y += 300;
    }
    const fns = (['sum', 'avg', 'min', 'max'] as SummaryFn[]).filter(fn => summaries.some(x => x.fns.includes(fn)));
    for (const fn of fns) {
      b.add('Label', `${grand ? 'Grand' : ''}${FN_CAPTION[fn]}_Label`, id, detailStart, y, 1200, 255, { Caption: grand && fn === 'sum' ? 'Grand Total' : FN_CAPTION[fn], Font: st.label, ForeColor: st.color });
      for (const sm of summaries.filter(x => x.fns.includes(fn))) {
        const fd = o.fields.find(x => x.name === sm.field)!;
        const i = colOf(fd.name);
        b.add('TextBox', `${grand ? 'Grand' : ''}${FN_CAPTION[fn]}Of${fd.name}`, id, xs[i], y, widths[i], 255, {
          ControlSource: `=${FN_CAPTION[fn]}(${br(fd.name)})`, Font: { ...st.body, bold: grand }, ...fieldFormat(fd),
          ...(fn === 'avg' && !fd.format && fd.type !== 'currency' ? { Format: 'Standard' } : {}),
        });
      }
      y += 300;
    }
    if (o.percent && !grand && fns.includes('sum')) {
      b.add('Label', 'Percent_Label', id, detailStart, y, 1200, 255, { Caption: 'Percent', Font: st.label, ForeColor: st.color });
      for (const sm of summaries.filter(x => x.fns.includes('sum'))) {
        const fd = o.fields.find(x => x.name === sm.field)!;
        const i = colOf(fd.name);
        b.add('TextBox', `PercentOf${fd.name}`, id, xs[i], y, widths[i], 255, {
          ControlSource: `=Sum(${br(fd.name)}) / ${br(`GrandSumOf${fd.name}`.replace(/[^A-Za-z0-9_]/g, '_'))}`, Font: st.body, Format: 'Percent', DecimalPlaces: 2,
        });
      }
      y += 300;
    }
    s.height = y + 120;
  };
  groups.forEach((g, L) => {
    if (!sec(groupFooterId(L)).enabled) return;
    const label = g.field.caption || g.field.name;
    summaryRows(groupFooterId(L),
      `="Summary for " & ${strLit(`'${label}' = `)} & ${br(g.field.name)} & " (" & Count(*) & " " & IIf(Count(*) = 1, "detail record", "detail records") & ")"`, false);
  });
  const rf = sec('reportFooter');
  if (summaries.length) {
    b.line('reportFooter', detailStart, 40, right - detailStart, st.lineColor, 2);
    summaryRows('reportFooter', null, true);
  } else rf.height = 0;
  return def;
}

function buildColumnar(b: Builder, o: BuildOptions, st: Style, pageW: number): void {
  const def = b.def;
  const det = reportSection(def, 'detail')!;
  reportSection(def, 'pageHeader')!.height = 0;
  reportSection(def, 'reportFooter')!.height = 0;
  const labelW = Math.min(2400, Math.max(...o.fields.map(fd => textWidth(fd.caption || fd.name, st.label) + 200), 1200));
  let y = 120;
  for (const fd of o.fields) {
    b.add('Label', `${fd.name}_Label`, 'detail', 0, y, labelW, 255, { Caption: fd.caption || fd.name, Font: st.label, ForeColor: st.color });
    const memo = fd.type === 'memo';
    const w = Math.min(pageW - labelW - 120, naturalWidth(fd, st) * (memo ? 2 : 1.4));
    if (fd.type === 'yesno') b.add('CheckBox', fd.name, 'detail', labelW + 120, y + 40, 180, 180, { ControlSource: fd.name });
    else b.add('TextBox', fd.name, 'detail', labelW + 120, y, Math.round(w), 255, { ControlSource: fd.name, Font: st.body, TextAlign: 'left', ...fieldFormat(fd), ...(memo ? { CanGrow: true } : {}) });
    if (memo) det.canGrow = true;
    y += 330;
  }
  b.line('detail', 0, y + 60, pageW, st.lineColor);
  det.height = y + 180;
  det.keepTogether = true;
}
