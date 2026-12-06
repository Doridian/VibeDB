// The stored report: what the Report Wizard, AutoReport and (later) Report Design make, and what the report engine lays out
// onto pages. A report is a vdb_objects row of kind 'report' whose data is `JSON.stringify(ReportDef)`; `parseReport`
// reads it back, filling defaults, so older or partial JSON stays usable.
//
// Controls are the form model's controls (same types, same props, lengths in twips) with a report section id instead of a
// form section. Reports add a few control props: RunningSum ('no' | 'group' | 'all') and HideDuplicates.
//
// Sections: Report Header/Footer, Page Header/Footer, Detail, and a header and/or footer per Sorting and Grouping level
// (`groupHeader0`, `groupFooter0` ... by level index, outermost first).

import type { FontValue } from '@vb/model/types';
import { COLOR, controlDefaults, type FormControl, type FormControlType, type FormPropValue } from '../forms/formModel';

export const REPORT_VERSION = 1;

export type ReportSectionKind = 'reportHeader' | 'pageHeader' | 'groupHeader' | 'detail' | 'groupFooter' | 'pageFooter' | 'reportFooter';
/** 'reportHeader' | 'pageHeader' | 'detail' | 'pageFooter' | 'reportFooter' | `groupHeader${n}` | `groupFooter${n}`. */
export type ReportSectionId = string;

export type ForceNewPage = 'none' | 'before' | 'after' | 'beforeAndAfter';
export type GroupOn = 'each' | 'prefix' | 'year' | 'qtr' | 'month' | 'week' | 'day' | 'hour' | 'minute' | 'interval';
export type GroupKeepTogether = 'no' | 'whole' | 'first';
/** On which pages the page header / footer prints. */
export type PageBandOn = 'all' | 'notWithRH' | 'notWithRF' | 'notWithRHF';

export interface ReportSection {
  id: ReportSectionId;
  kind: ReportSectionKind;
  /** The Sorting and Grouping level of a group header/footer. */
  level?: number;
  /** Present in the report (header/footer pairs are switched together; a group's from its GroupHeader/GroupFooter). */
  enabled: boolean;
  height: number;
  visible: boolean;
  backColor: number;
  canGrow: boolean;
  canShrink: boolean;
  forceNewPage: ForceNewPage;
  /** The section is not split over two pages. Sections are never split here, so this only matters for the record. */
  keepTogether: boolean;
  /** A group header printed again at the top of each page its group continues on. */
  repeatSection: boolean;
  /** OnFormat, OnPrint, OnRetreat: '[Event Procedure]' or ''. */
  events: Record<string, string>;
}

export interface GroupLevel {
  /** A field name or '=expression'. */
  controlSource: string;
  descending: boolean;
  groupHeader: boolean;
  groupFooter: boolean;
  groupOn: GroupOn;
  /** Prefix Characters (n characters) or Interval (n): the interval; also every n years/months ... */
  groupInterval: number;
  keepTogether: GroupKeepTogether;
}

export interface PageSetup {
  /** 1 = Letter, 9 = A4 (VB's vbPRPS numbers, as VibeBasic's print pipeline). */
  paperSize: number;
  orientation: 'portrait' | 'landscape';
  marginLeft: number;
  marginRight: number;
  marginTop: number;
  marginBottom: number;
}

export interface ReportProps {
  Caption: string;
  /** A table name, a saved query name, or a SELECT statement (Jet SQL). '' = unbound report (one detail band). */
  RecordSource: string;
  Filter: string;
  FilterOn: boolean;
  /** ORDER BY list (Jet SQL, no keyword); applies after the grouping levels. */
  OrderBy: string;
  OrderByOn: boolean;
  /** Width of the sections, twips. */
  Width: number;
  PageHeader: PageBandOn;
  PageFooter: PageBandOn;
  page: PageSetup;
  HasModule: boolean;
  /** OnOpen, OnClose, OnActivate, OnDeactivate, OnNoData, OnPage, OnError: '[Event Procedure]' or ''. */
  events: Record<string, string>;
}

export type ReportControl = Omit<FormControl, 'section'> & { section: ReportSectionId };

export interface ReportDef {
  version: number;
  props: ReportProps;
  groups: GroupLevel[];
  sections: ReportSection[];
  /** Back-to-front. */
  controls: ReportControl[];
  /** The report's class module (Report_<name>). */
  code: string;
}

export const PAPER: Record<number, { name: string; width: number; height: number }> = {
  1: { name: 'Letter', width: 12240, height: 15840 },
  9: { name: 'A4', width: 11906, height: 16838 },
};

export const REPORT_FONT: FontValue = { name: 'Arial', size: 10, bold: false, italic: false, underline: false };

export const SECTION_TITLE: Record<ReportSectionKind, string> = {
  reportHeader: 'Report Header', pageHeader: 'Page Header', groupHeader: 'Group Header', detail: 'Detail',
  groupFooter: 'Group Footer', pageFooter: 'Page Footer', reportFooter: 'Report Footer',
};

export const reportModuleName = (name: string) => `Report_${name}`;
export const groupHeaderId = (level: number) => `groupHeader${level}`;
export const groupFooterId = (level: number) => `groupFooter${level}`;

export function defaultPageSetup(): PageSetup {
  return { paperSize: 1, orientation: 'portrait', marginLeft: 1440, marginRight: 1440, marginTop: 1440, marginBottom: 1440 };
}

export function defaultReportProps(): ReportProps {
  return {
    Caption: '', RecordSource: '', Filter: '', FilterOn: false, OrderBy: '', OrderByOn: false, Width: 9360,
    PageHeader: 'all', PageFooter: 'all', page: defaultPageSetup(), HasModule: false, events: {},
  };
}

export function defaultGroup(controlSource = ''): GroupLevel {
  return { controlSource, descending: false, groupHeader: true, groupFooter: false, groupOn: 'each', groupInterval: 1, keepTogether: 'no' };
}

export function defaultReportSection(id: ReportSectionId): ReportSection {
  const m = /^(groupHeader|groupFooter)(\d+)$/.exec(id);
  const kind = (m ? m[1] : id) as ReportSectionKind;
  return {
    id, kind, ...(m ? { level: Number(m[2]) } : {}),
    enabled: kind === 'detail' || kind === 'pageHeader' || kind === 'pageFooter' || !!m,
    height: kind === 'detail' ? 360 : kind === 'pageHeader' || kind === 'pageFooter' ? 480 : 600,
    visible: true, backColor: COLOR.white, canGrow: false, canShrink: false, forceNewPage: 'none',
    keepTogether: true, repeatSection: false, events: {},
  };
}

/** The section ids in print order for the report's grouping levels. */
export function sectionOrder(groups: readonly GroupLevel[]): ReportSectionId[] {
  return [
    'reportHeader', 'pageHeader', ...groups.map((_, i) => groupHeaderId(i)), 'detail',
    ...groups.map((_, i) => groupFooterId(groups.length - 1 - i)), 'pageFooter', 'reportFooter',
  ];
}

/** A new blank report (Page Header/Footer and Detail on, as the classic tool starts one). */
export function newReport(): ReportDef {
  const def: ReportDef = { version: REPORT_VERSION, props: defaultReportProps(), groups: [], sections: [], controls: [], code: '' };
  def.sections = sectionOrder([]).map(defaultReportSection);
  return def;
}

/**
 * Makes `def.sections` match `def.groups`: one header and footer per level (enabled by GroupHeader / GroupFooter), kept
 * sections keep their settings, sections of removed levels and their controls go.
 */
export function syncGroupSections(def: ReportDef): void {
  const old = new Map(def.sections.map(s => [s.id, s]));
  def.sections = sectionOrder(def.groups).map(id => {
    const s = old.get(id) ?? defaultReportSection(id);
    const m = /^(groupHeader|groupFooter)(\d+)$/.exec(id);
    if (m) {
      const g = def.groups[Number(m[2])];
      s.enabled = m[1] === 'groupHeader' ? g.groupHeader : g.groupFooter;
    }
    return s;
  });
  const ids = new Set(def.sections.map(s => s.id));
  def.controls = def.controls.filter(c => ids.has(c.section));
}

function parseGroup(g: Partial<GroupLevel> | undefined): GroupLevel {
  const out = { ...defaultGroup(), ...(g ?? {}) };
  out.groupInterval = Math.max(1, Math.floor(Number(out.groupInterval) || 1));
  return out;
}

/** Reads a stored report, filling every missing property with its default. Throws on JSON that is not a report. */
export function parseReport(json: string): ReportDef {
  const raw = JSON.parse(json) as Partial<ReportDef>;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Not a report');
  const props = { ...defaultReportProps(), ...(raw.props ?? {}) } as ReportProps;
  props.page = { ...defaultPageSetup(), ...(raw.props?.page ?? {}) };
  props.events = { ...(raw.props?.events ?? {}) };
  const groups = (raw.groups ?? []).map(parseGroup);
  const stored = new Map((raw.sections ?? []).map(s => [s.id, s]));
  const sections = sectionOrder(groups).map(id => {
    const s = stored.get(id);
    const d = defaultReportSection(id);
    const out: ReportSection = { ...d, ...(s ?? {}), id, kind: d.kind, events: { ...(s?.events ?? {}) } };
    if (d.level !== undefined) out.level = d.level;
    if (id === 'detail') out.enabled = true;
    else if (out.kind === 'groupHeader') out.enabled = groups[out.level!].groupHeader;
    else if (out.kind === 'groupFooter') out.enabled = groups[out.level!].groupFooter;
    else if (!s) out.enabled = d.enabled;
    return out;
  });
  const ids = new Set(sections.map(s => s.id));
  const controls = (raw.controls ?? [])
    .filter(c => c && ids.has(c.section))
    .map(c => ({ ...c, parentId: c.parentId ?? null, props: { ...(c.props ?? {}) } }));
  return { version: REPORT_VERSION, props, groups, sections, controls, code: raw.code ?? '' };
}

export function serializeReport(r: ReportDef): string {
  return JSON.stringify(r);
}

export function reportSection(r: ReportDef, id: ReportSectionId): ReportSection | undefined {
  return r.sections.find(s => s.id === id);
}

export function controlsInSection(r: ReportDef, id: ReportSectionId): ReportControl[] {
  return r.controls.filter(c => c.section === id);
}

/** A report control's defaults: the form control's, with the report look (Arial, no sunken boxes, transparent). */
export function reportControlDefaults(type: FormControlType): Record<string, FormPropValue> {
  const d = controlDefaults(type);
  if ('Font' in d) d.Font = { ...REPORT_FONT };
  if (type === 'TextBox') Object.assign(d, { BackStyle: 'transparent', BorderStyle: 'transparent', SpecialEffect: 'flat', RunningSum: 'no', HideDuplicates: false });
  if (type === 'Label') Object.assign(d, { BackStyle: 'transparent' });
  if (type === 'CheckBox') Object.assign(d, { SpecialEffect: 'flat' });
  return d;
}

/** A control's prop, or its type's report default. */
export function rprop<T extends FormPropValue>(c: ReportControl, name: string): T {
  return (name in c.props ? c.props[name] : reportControlDefaults(c.type)[name]) as T;
}

/** The printable width of a page (paper width minus the side margins), twips. */
export function printableWidth(p: PageSetup): number {
  const paper = PAPER[p.paperSize] ?? PAPER[1];
  const w = p.orientation === 'landscape' ? paper.height : paper.width;
  return w - p.marginLeft - p.marginRight;
}

/** A row of the Sorting and Grouping dialog: the level, and the index it had before (its sections move with it). */
export interface GroupingRow { group: GroupLevel; from?: number }

/** The old section id → new section id of each kept level's header and footer. */
function groupRemap(rows: readonly GroupingRow[]): Map<string, string> {
  const remap = new Map<string, string>();
  rows.forEach((r, i) => {
    if (r.from === undefined) return;
    remap.set(groupHeaderId(r.from), groupHeaderId(i));
    remap.set(groupFooterId(r.from), groupFooterId(i));
  });
  return remap;
}

/** How many controls applying `rows` would delete (levels removed, group headers/footers turned off). */
export function groupingLosses(def: ReportDef, rows: readonly GroupingRow[]): number {
  const remap = groupRemap(rows);
  return def.controls.filter(c => {
    if (!/^group(Header|Footer)\d+$/.test(c.section)) return false;
    const to = remap.get(c.section);
    if (!to) return true;
    const m = /^group(Header|Footer)(\d+)$/.exec(to)!;
    const g = rows[Number(m[2])].group;
    return m[1] === 'Header' ? !g.groupHeader : !g.groupFooter;
  }).length;
}

/**
 * Applies the Sorting and Grouping dialog: `rows` are the levels in their new order. Kept levels take their sections
 * (and controls) along; sections of removed levels, and headers/footers turned off, go with their controls.
 */
export function applyGrouping(def: ReportDef, rows: readonly GroupingRow[]): void {
  const remap = groupRemap(rows);
  const old = new Map(def.sections.map(s => [s.id, s]));
  def.controls = def.controls.filter(c => {
    if (!/^group(Header|Footer)\d+$/.test(c.section)) return true;
    const to = remap.get(c.section);
    if (!to) return false;
    c.section = to;
    return true;
  });
  const moved = new Map<string, ReportSection>();
  for (const [from, to] of remap) {
    const s = old.get(from);
    if (s) moved.set(to, { ...s, id: to, level: Number(/\d+$/.exec(to)![0]) });
  }
  def.groups = rows.map(r => ({ ...r.group }));
  def.sections = sectionOrder(def.groups).map(id => {
    const m = /^group(Header|Footer)(\d+)$/.exec(id);
    if (!m) return old.get(id) ?? defaultReportSection(id);
    const s = moved.get(id) ?? defaultReportSection(id);
    const g = def.groups[Number(m[2])];
    s.enabled = m[1] === 'Header' ? g.groupHeader : g.groupFooter;
    return s;
  });
  const off = new Set(def.sections.filter(s => !s.enabled && (s.kind === 'groupHeader' || s.kind === 'groupFooter')).map(s => s.id));
  def.controls = def.controls.filter(c => !off.has(c.section));
}
