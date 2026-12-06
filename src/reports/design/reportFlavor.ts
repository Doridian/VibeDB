// Report Design's flavor of the design window (src/forms/design/flavor.ts): a ReportDef seen as a FormDef (same
// controls; sections by id: report/page header/footer, a header and footer per Sorting and Grouping level, detail), the
// report's property sheet (page setup, Force New Page, Keep Together, Repeat Section, Running Sum, Hide Duplicates ...)
// and the report events with their classic signatures.

import { EVENT_PROCEDURE, controlDefaults, type FormControl, type FormDef } from '../../forms/formModel';
import type { DesignFlavor } from '../../forms/design/flavor';
import { EVENT_SIGNATURES } from '../../forms/design/eventProcs';
import {
  controlPropDefs, displayValue, parseValue, readProp as readFormProp, spaced, writeProp as writeFormProp, type PropDef, type PropKind,
  type PropTab, type Target,
} from '../../forms/design/propertyDefs';
import {
  newReport, parseReport, reportControlDefaults, sectionOrder, serializeReport, type ForceNewPage, type ReportDef, type ReportSection,
} from '../reportModel';

const p = (name: string, tab: PropTab, kind: PropKind, label?: string, items?: [string, string][]): PropDef =>
  ({ name, tab, kind, label: label ?? spaced(name), items });

export const REPORT_EVENTS = ['OnOpen', 'OnClose', 'OnActivate', 'OnDeactivate', 'OnNoData', 'OnPage', 'OnError'];
export const REPORT_SECTION_EVENTS = ['OnFormat', 'OnPrint', 'OnRetreat'];

/** Report event properties → procedure event name and parameters (the form's for Open/Close/Activate/Deactivate/Error). */
export const REPORT_SIGNATURES: Record<string, { event: string; params: string }> = {
  ...EVENT_SIGNATURES,
  OnNoData: { event: 'NoData', params: 'Cancel As Integer' },
  OnPage: { event: 'Page', params: '' },
  OnFormat: { event: 'Format', params: 'Cancel As Integer, FormatCount As Integer' },
  OnPrint: { event: 'Print', params: 'Cancel As Integer, PrintCount As Integer' },
  OnRetreat: { event: 'Retreat', params: '' },
};

const PAGE_BAND: [string, string][] = [['all', 'All Pages'], ['notWithRH', 'Not with Rpt Hdr'], ['notWithRF', 'Not with Rpt Ftr'], ['notWithRHF', 'Not with Rpt Hdr/Ftr']];
/** Page setup lives in `props.page`; the sheet shows it as report properties. */
const PAGE_PROPS: Record<string, keyof ReportDef['props']['page']> = {
  PaperSize: 'paperSize', Orientation: 'orientation', LeftMargin: 'marginLeft', RightMargin: 'marginRight', TopMargin: 'marginTop', BottomMargin: 'marginBottom',
};

const REPORT_PROPS: PropDef[] = [
  p('Caption', 'format', 'text'),
  p('PageHeader', 'format', 'enum', undefined, PAGE_BAND), p('PageFooter', 'format', 'enum', undefined, PAGE_BAND),
  p('Width', 'format', 'length'),
  p('PaperSize', 'format', 'enum', undefined, [['1', 'Letter'], ['9', 'A4']]),
  p('Orientation', 'format', 'enum', undefined, [['portrait', 'Portrait'], ['landscape', 'Landscape']]),
  p('LeftMargin', 'format', 'length'), p('RightMargin', 'format', 'length'), p('TopMargin', 'format', 'length'), p('BottomMargin', 'format', 'length'),
  p('RecordSource', 'data', 'recordSource'), p('Filter', 'data', 'text'), p('FilterOn', 'data', 'bool'),
  p('OrderBy', 'data', 'text'), p('OrderByOn', 'data', 'bool'),
  ...REPORT_EVENTS.map(e => p(e, 'event', 'event')),
  p('HasModule', 'other', 'bool'),
];

const FORCE: [ForceNewPage, string][] = [['none', 'None'], ['before', 'Before Section'], ['after', 'After Section'], ['beforeAndAfter', 'Before & After']];

function sectionProps(s: ReportSection | undefined): PropDef[] {
  const out: PropDef[] = [];
  if (s && s.kind !== 'pageHeader' && s.kind !== 'pageFooter') out.push(p('ForceNewPage', 'format', 'enum', undefined, FORCE), p('KeepTogether', 'format', 'bool'));
  out.push(p('Visible', 'format', 'bool'), p('CanGrow', 'format', 'bool'), p('CanShrink', 'format', 'bool'));
  if (s?.kind === 'groupHeader') out.push(p('RepeatSection', 'format', 'bool'));
  out.push(p('Height', 'format', 'length'), p('BackColor', 'format', 'color'));
  out.push(...REPORT_SECTION_EVENTS.map(e => p(e, 'event', 'event')));
  return out;
}

/** What a printed control does not have: the form-only data and other properties, and every event. */
const NOT_ON_REPORTS = new Set(['TabStop', 'TabIndex', 'StatusBarText', 'Enabled', 'Locked', 'InputMask', 'DefaultValue', 'ValidationRule',
  'ValidationText', 'LimitToList', 'AutoExpand', 'Default', 'Cancel', 'ListRows', 'ListWidth', 'ControlTipText', 'TripleState']);

function reportControlProps(type: FormControl['type']): PropDef[] {
  const out = controlPropDefs(type).filter(d => d.tab !== 'event' && !NOT_ON_REPORTS.has(d.name));
  if (type === 'TextBox') {
    const at = out.findIndex(d => d.name === 'TextAlign');
    out.splice(at + 1, 0, p('HideDuplicates', 'format', 'bool'));
    const ds = out.findIndex(d => d.name === 'ControlSource');
    out.splice(ds + 1, 0, p('RunningSum', 'data', 'enum', undefined, [['no', 'No'], ['group', 'Over Group'], ['all', 'Over All']]));
  }
  return out;
}

const asReport = (def: FormDef) => def as unknown as ReportDef;
const sectionOf = (def: FormDef, id: string) => asReport(def).sections.find(s => s.id === id);

function propDefs(def: FormDef, t: Target): PropDef[] {
  if (t.kind === 'form') return REPORT_PROPS;
  if (t.kind === 'section') return sectionProps(sectionOf(def, t.section));
  const cs = t.ids.map(id => def.controls.find(c => c.id === id)).filter((c): c is FormControl => !!c);
  if (!cs.length) return [];
  const first = reportControlProps(cs[0].type);
  if (cs.length === 1) return first;
  const others = cs.slice(1).map(c => new Set(reportControlProps(c.type).map(d => d.name)));
  return first.filter(d => d.name !== 'Name' && others.every(s => s.has(d.name)));
}

function readProp(def: FormDef, t: Target, d: PropDef): string {
  const r = asReport(def);
  if (t.kind === 'form' && d.name in PAGE_PROPS) {
    const raw = r.props.page[PAGE_PROPS[d.name]];
    return displayValue(d, d.kind === 'length' ? Number(raw) : String(raw));
  }
  if (t.kind === 'section') {
    const s = sectionOf(def, t.section);
    if (s && d.name === 'ForceNewPage') return displayValue(d, s.forceNewPage);
    if (s && d.name === 'KeepTogether') return displayValue(d, s.keepTogether);
    if (s && d.name === 'RepeatSection') return displayValue(d, s.repeatSection);
  }
  if (t.kind === 'controls' && (d.name === 'RunningSum' || d.name === 'HideDuplicates')) {
    const vals = t.ids.map(id => def.controls.find(c => c.id === id)).map(c => displayValue(d, c ? (d.name in c.props ? c.props[d.name] : reportControlDefaults(c.type)[d.name]) : undefined));
    return vals.length && vals.every(v => v === vals[0]) ? vals[0] : '';
  }
  return readFormProp(def, t, d);
}

function writeProp(def: FormDef, t: Target, d: PropDef, text: string): string | null {
  const r = asReport(def);
  if (t.kind === 'form' && d.name in PAGE_PROPS) {
    const v = parseValue(d, text);
    if ('error' in v) return v.error;
    const key = PAGE_PROPS[d.name];
    (r.props.page as unknown as Record<string, unknown>)[key] = key === 'paperSize' ? Number(v.value) : v.value;
    return null;
  }
  if (t.kind === 'section') {
    const s = sectionOf(def, t.section);
    if (s && (d.name === 'ForceNewPage' || d.name === 'KeepTogether' || d.name === 'RepeatSection')) {
      const v = parseValue(d, text);
      if ('error' in v) return v.error;
      if (d.name === 'ForceNewPage') s.forceNewPage = v.value as ForceNewPage;
      else if (d.name === 'KeepTogether') s.keepTogether = !!v.value;
      else s.repeatSection = !!v.value;
      return null;
    }
    if (s && d.kind === 'event') {
      const v = parseValue(d, text);
      if ('error' in v) return v.error;
      s.events[d.name] = String(v.value);
      if (v.value === EVENT_PROCEDURE) r.props.HasModule = true;
      return null;
    }
  }
  return writeFormProp(def, t, d, text);
}

const SECTION_OBJECT: Record<string, string> = {
  reportHeader: 'ReportHeader', pageHeader: 'PageHeaderSection', detail: 'Detail', pageFooter: 'PageFooterSection', reportFooter: 'ReportFooter',
};

/** The object part of a report section's procedures: ReportHeader, PageHeaderSection, GroupHeader0, Detail ... */
export function reportSectionObject(id: string): string {
  const m = /^group(Header|Footer)(\d+)$/.exec(id);
  return m ? `Group${m[1]}${m[2]}` : SECTION_OBJECT[id] ?? id;
}

/** "Report Header", "CategoryName Header" (a group's field), "Detail" ... */
export function reportSectionCaption(def: ReportDef, id: string): string {
  const m = /^group(Header|Footer)(\d+)$/.exec(id);
  if (m) {
    const src = def.groups[Number(m[2])]?.controlSource.replace(/^=/, '').replace(/^\[(.*)\]$/, '$1') || `Group ${Number(m[2]) + 1}`;
    return `${src} ${m[1]}`;
  }
  return ({ reportHeader: 'Report Header', pageHeader: 'Page Header', detail: 'Detail', pageFooter: 'Page Footer', reportFooter: 'Report Footer' } as Record<string, string>)[id] ?? id;
}

/** The report look for a new control: the keys where the report default differs from the form's. */
export function decorateReportControl(c: FormControl): void {
  const r = reportControlDefaults(c.type), f = controlDefaults(c.type);
  for (const [k, v] of Object.entries(r)) {
    if (k in c.props) continue;
    if (JSON.stringify(f[k]) !== JSON.stringify(v)) c.props[k] = typeof v === 'object' && v ? { ...v } : v;
  }
}

export const REPORT_FLAVOR: DesignFlavor = {
  noun: 'Report',
  // the designer draws controls with the form's defaults: stored report controls get the report look spelled out
  parse: json => {
    const def = parseReport(json) as unknown as FormDef;
    for (const c of def.controls) decorateReportControl(c);
    return def;
  },
  serialize: def => serializeReport(asReport(def)),
  blank: () => newReport() as unknown as FormDef,
  sectionIds: def => sectionOrder(asReport(def).groups),
  sectionCaption: (def, id) => reportSectionCaption(asReport(def), id),
  sectionObject: (_def, id) => reportSectionObject(id),
  propDefs, readProp, writeProp,
  eventSignature: e => REPORT_SIGNATURES[e],
  sectionPairs: [
    { label: 'Pa&ge Header/Footer', ids: ['pageHeader', 'pageFooter'] },
    { label: 'Report &Header/Footer', ids: ['reportHeader', 'reportFooter'] },
  ],
  decorate: decorateReportControl,
  defaultEvent: t => (t.kind === 'form' ? 'OnOpen' : t.kind === 'section' ? 'OnFormat' : null),
  tabOrder: false,
};
