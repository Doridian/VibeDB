// The VBA side of an open report: `Me` in its module and `Reports!Name` (ReportObject), its controls (ReportCtlObject),
// its sections (`Me.Section(acDetail)`) and the fields of the current record. The layout engine stays pure: event code
// changes `live` (LiveProps), which the engine reads for every band, and reads values through the band being laid out.
//
// ReportEvents fires the report's event procedures (Open, NoData, Page, Close, <Section>_Format / _Print) through a
// `fire` function the program provides, and is the engine's ReportHooks.

import type { VBObject } from '@vb/lang/host';
import { VBRuntimeError } from '@vb/lang/errors';
import { Empty, Null, VBRef, toBool, toNumber, toStr, type VBValue } from '@vb/lang/values';
import type { FontValue } from '@vb/model/types';
import type { FormPropValue } from '../forms/formModel';
import { newLiveProps, type BandEvent, type LiveProps, type ReportHooks } from './engine';
import { reportModuleName, rprop, type ReportControl, type ReportDef } from './reportModel';
import { reportSectionObject } from './design/reportFlavor';

const lc = (s: string) => s.toLowerCase();

/** acDetail = 0, acHeader = 1, acFooter = 2, acPageHeader = 3, acPageFooter = 4, then a header and footer per level. */
export function sectionIdOf(def: ReportDef, key: VBValue): string | undefined {
  if (typeof key === 'string') {
    const k = lc(key);
    const byName = def.sections.find(s => lc(reportSectionObject(s.id)) === k || lc(s.id) === k);
    return byName?.id;
  }
  const n = toNumber(key);
  const fixed = ['detail', 'reportHeader', 'reportFooter', 'pageHeader', 'pageFooter'][n];
  if (fixed) return fixed;
  if (n >= 5) return `${(n - 5) % 2 === 0 ? 'groupHeader' : 'groupFooter'}${Math.floor((n - 5) / 2)}`;
  return undefined;
}

const REPORT_PROPS = new Set([
  'name', 'caption', 'recordsource', 'filter', 'filteron', 'orderby', 'orderbyon', 'page', 'pages', 'report', 'openargs', 'hasdata',
  'visible', 'section', 'controls', 'count', 'movelayout', 'nextrecord', 'printsection', 'formatcount', 'printcount', 'hwnd',
  'width', 'hasmodule', 'printcount', 'currentview',
]);

export class ReportObject implements VBObject {
  readonly vbTypeName = 'Report';
  readonly defaultMember = 'Controls';
  readonly live: LiveProps = newLiveProps();
  /** The band whose event runs (values of controls and fields), or null. */
  band: BandEvent | null = null;
  page = 0;
  pages = 0;
  hasData = true;
  /** MoveLayout / NextRecord / PrintSection: accepted, not acted on. */
  private flags = { movelayout: true, nextrecord: true, printsection: true };
  private ctls = new Map<string, ReportCtlObject>();
  /** Set while the report is open in Print Preview (Reports!). */
  isOpen = false;

  /** `def` is the report's own copy: Open may change RecordSource, Filter, OrderBy before the records are read. */
  constructor(readonly name: string, readonly def: ReportDef, readonly openArgs: VBValue = Null) {}

  get moduleName(): string { return reportModuleName(this.name); }

  ctl(name: string): ReportCtlObject | undefined {
    const c = this.def.controls.find(x => lc(x.name) === lc(name));
    if (!c) return undefined;
    let o = this.ctls.get(c.id);
    if (!o) { o = new ReportCtlObject(this, c); this.ctls.set(c.id, o); }
    return o;
  }

  /** The value of a field (or control) of the current band; undefined when the name is unknown. */
  value(name: string): VBValue | undefined {
    return this.band ? this.band.value(name) : undefined;
  }

  hasMember(name: string): boolean {
    return REPORT_PROPS.has(lc(name)) || !!this.ctl(name) || this.value(name) !== undefined;
  }

  getMember(name: string, args: VBValue[]): VBValue {
    const p = this.def.props;
    switch (lc(name)) {
      case 'controls': {
        if (!args.length) return this;
        const key = args[0];
        const n = typeof key === 'number' ? this.def.controls[key]?.name : toStr(key);
        const c = n !== undefined ? this.ctl(n) : undefined;
        if (c) return c;
        if (n !== undefined) {
          const v = this.value(n);
          if (v !== undefined) return new ReportFieldObj(this, n);
          if (REPORT_PROPS.has(lc(n)) && lc(n) !== 'controls') return this.getMember(n, []);
        }
        throw new VBRuntimeError(2465, `VibeDB can't find the field '${toStr(key)}' referred to in your expression.`);
      }
      case 'count': return this.def.controls.length;
      case 'name': return this.name;
      case 'caption': return p.Caption || this.name;
      case 'recordsource': return p.RecordSource;
      case 'filter': return p.Filter;
      case 'filteron': return p.FilterOn;
      case 'orderby': return p.OrderBy;
      case 'orderbyon': return p.OrderByOn;
      case 'page': return this.page || this.band?.page || 1;
      case 'pages': return this.pages || this.band?.pages || 0;
      case 'report': return args.length ? this.getMember('Controls', args) : this;
      case 'openargs': return this.openArgs;
      case 'hasdata': return this.hasData ? -1 : 0;
      case 'visible': return true;
      case 'width': return p.Width;
      case 'hasmodule': return p.HasModule;
      case 'formatcount': case 'printcount': return 1;
      case 'currentview': return 5;   // acCurViewPreview
      case 'hwnd': return 0;
      case 'movelayout': case 'nextrecord': case 'printsection': return this.flags[lc(name) as 'movelayout'];
      case 'section': {
        if (!args.length) throw new VBRuntimeError(450);
        const id = sectionIdOf(this.def, args[0]);
        if (!id || !this.def.sections.some(s => s.id === id && s.enabled)) throw new VBRuntimeError(2462, 'The section number you entered is invalid.');
        return new ReportSectionObj(this, id);
      }
    }
    const c = this.ctl(name);
    if (c) return args.length ? c.getMember('Value') : c;
    if (this.value(name) !== undefined) return new ReportFieldObj(this, name);
    throw new VBRuntimeError(438);
  }

  setMember(name: string, _args: VBValue[], value: VBValue): void {
    const p = this.def.props;
    switch (lc(name)) {
      case 'caption': p.Caption = toStr(value); return;
      case 'recordsource': p.RecordSource = toStr(value); return;
      case 'filter': p.Filter = toStr(value); return;
      case 'filteron': p.FilterOn = toBool(value); return;
      case 'orderby': p.OrderBy = toStr(value); return;
      case 'orderbyon': p.OrderByOn = toBool(value); return;
      case 'movelayout': case 'nextrecord': case 'printsection': this.flags[lc(name) as 'movelayout'] = toBool(value); return;
      case 'visible': return;
    }
    const c = this.ctl(name);
    if (c) { c.setMember('Value', [], value); return; }
    throw new VBRuntimeError(438);
  }

  callMethod(name: string, args: VBValue[]): VBValue {
    switch (lc(name)) {
      case 'requery': case 'repaint': case 'line': case 'circle': case 'pset': case 'print': return Empty;
    }
    return this.getMember(name, args);
  }

  items(): VBObject[] { return this.def.controls.map(c => this.ctl(c.name)!); }
}

/** A field of the current record that is not a control (`Me!Discontinued`). */
class ReportFieldObj implements VBObject {
  readonly vbTypeName = 'Field';
  readonly defaultMember = 'Value';
  constructor(private readonly r: ReportObject, private readonly field: string) {}
  hasMember(name: string): boolean { return ['value', 'name'].includes(lc(name)); }
  getMember(name: string): VBValue {
    if (lc(name) === 'name') return this.field;
    return this.r.value(this.field) ?? Null;
  }
  setMember(): void { throw new VBRuntimeError(2448, "You can't assign a value to this object."); }
  callMethod(name: string): VBValue { return this.getMember(name); }
}

const FONT_KEY: Record<string, keyof FontValue> = { fontname: 'name', fontsize: 'size', fontbold: 'bold', fontitalic: 'italic', fontunderline: 'underline' };
const CTL_PROPS = new Set(['name', 'value', 'text', 'visible', 'caption', 'forecolor', 'backcolor', 'backstyle', 'bordercolor', 'controlsource',
  'left', 'top', 'width', 'height', 'controltype', 'section', 'cangrow', 'oldvalue', 'format', ...Object.keys(FONT_KEY)]);

/** A control of a report: its value in the current band; Visible, Caption, colours and font set by event code. */
export class ReportCtlObject implements VBObject {
  readonly vbTypeName = 'Control';
  readonly defaultMember = 'Value';
  constructor(private readonly r: ReportObject, readonly c: ReportControl) {}

  private live(): Record<string, FormPropValue> {
    let o = this.r.live.controls.get(this.c.id);
    if (!o) { o = {}; this.r.live.controls.set(this.c.id, o); }
    return o;
  }
  private get<T extends FormPropValue>(prop: string): T {
    const o = this.r.live.controls.get(this.c.id);
    return (o && prop in o ? o[prop] : rprop<T>(this.c, prop)) as T;
  }

  hasMember(name: string): boolean { return CTL_PROPS.has(lc(name)); }

  getMember(name: string): VBValue {
    const l = lc(name);
    if (l in FONT_KEY) return ((this.get<FontValue>('Font') ?? {}) as unknown as Record<string, VBValue>)[FONT_KEY[l]] ?? Null;
    switch (l) {
      case 'name': return this.c.name;
      case 'value': case 'text': case 'oldvalue': {
        if (this.c.type === 'Label') return this.get<string>('Caption') ?? '';
        const o = this.r.live.controls.get(this.c.id);
        if (o && 'Value' in o) return o.Value as VBValue;
        return this.r.value(this.c.name) ?? Null;
      }
      case 'visible': return this.get<boolean>('Visible') !== false;
      case 'caption': return String(this.get<string>('Caption') ?? '');
      case 'forecolor': case 'backcolor': case 'bordercolor': return Number(this.get(name === 'forecolor' ? 'ForeColor' : l === 'backcolor' ? 'BackColor' : 'BorderColor') ?? 0);
      case 'backstyle': return this.get<string>('BackStyle') === 'normal' ? 1 : 0;
      case 'controlsource': return String(this.get('ControlSource') ?? '');
      case 'format': return String(this.get('Format') ?? '');
      case 'left': return this.c.left;
      case 'top': return this.c.top;
      case 'width': return this.c.width;
      case 'height': return this.c.height;
      case 'section': return ['detail', 'reportHeader', 'reportFooter', 'pageHeader', 'pageFooter'].indexOf(this.c.section);
      case 'cangrow': return !!this.get('CanGrow');
    }
    throw new VBRuntimeError(438);
  }

  setMember(name: string, _args: VBValue[], value: VBValue): void {
    const l = lc(name);
    const o = this.live();
    if (l in FONT_KEY) {
      const f = { ...((this.get<FontValue>('Font') ?? {}) as FontValue) };
      const k = FONT_KEY[l];
      (f as unknown as Record<string, unknown>)[k] = k === 'name' ? toStr(value) : k === 'size' ? toNumber(value) : toBool(value);
      o.Font = f;
      return;
    }
    switch (l) {
      case 'value': case 'text':
        if (this.c.type === 'Label') { o.Caption = toStr(value); return; }
        o.Value = value as FormPropValue; return;
      case 'visible': o.Visible = toBool(value); return;
      case 'caption': o.Caption = toStr(value); return;
      case 'forecolor': o.ForeColor = toNumber(value); return;
      case 'backcolor': o.BackColor = toNumber(value); return;
      case 'bordercolor': o.BorderColor = toNumber(value); return;
      case 'backstyle': o.BackStyle = toNumber(value) === 0 ? 'transparent' : 'normal'; return;
      case 'format': o.Format = toStr(value); return;
    }
    throw new VBRuntimeError(438);
  }
  callMethod(name: string): VBValue { return this.getMember(name); }
}

/** `Me.Section(acDetail)`: Visible (for the bands still to come), Height, Name. */
class ReportSectionObj implements VBObject {
  readonly vbTypeName = 'Section';
  constructor(private readonly r: ReportObject, private readonly id: string) {}
  hasMember(name: string): boolean { return ['visible', 'height', 'name', 'backcolor', 'forcenewpage', 'keeptogether', 'cangrow', 'canshrink'].includes(lc(name)); }
  getMember(name: string): VBValue {
    const s = this.r.def.sections.find(x => x.id === this.id)!;
    switch (lc(name)) {
      case 'visible': return this.r.live.sections.get(this.id)?.visible ?? s.visible;
      case 'height': return s.height;
      case 'name': return reportSectionObject(this.id);
      case 'backcolor': return s.backColor;
      case 'cangrow': return s.canGrow;
      case 'canshrink': return s.canShrink;
      case 'keeptogether': return s.keepTogether;
      case 'forcenewpage': return ['none', 'before', 'after', 'beforeAndAfter'].indexOf(s.forceNewPage);
    }
    throw new VBRuntimeError(438);
  }
  setMember(name: string, _a: VBValue[], value: VBValue): void {
    if (lc(name) === 'visible') {
      const cur = this.r.live.sections.get(this.id) ?? {};
      this.r.live.sections.set(this.id, { ...cur, visible: toBool(value) });
      return;
    }
    if (this.hasMember(name)) return;   // accepted, not acted on
    throw new VBRuntimeError(438);
  }
  callMethod(name: string): VBValue { return this.getMember(name); }
}

/** Runs an event procedure of the report's module: `proc` with ByRef arguments. */
export type FireReport = (proc: string, args: VBRef[]) => Promise<void>;

/** The report's events for the engine and the shell. */
export class ReportEvents {
  constructor(readonly report: ReportObject, private readonly fire: FireReport, private readonly hasProc: (proc: string) => boolean,
    private readonly done: () => void = () => {}) {}

  private async cancel(proc: string, ...more: VBValue[]): Promise<boolean> {
    if (!this.hasProc(proc)) return false;
    const refs = [new VBRef(0), ...more.map(v => new VBRef(v))];
    await this.fire(proc, refs);
    return toBool(refs[0].value);
  }

  /** Report_Open: false when the code cancelled it. */
  async open(): Promise<boolean> { return !(await this.cancel('Report_Open')); }
  async activate(): Promise<void> { if (this.hasProc('Report_Activate')) await this.fire('Report_Activate', []); }
  /** Report_Close; the report is gone from the program afterwards. */
  async close(): Promise<void> {
    try { if (this.hasProc('Report_Close')) await this.fire('Report_Close', []); } finally { this.done(); }
  }
  /** The report did not open (Open or NoData cancelled it): gone without Close. */
  finish(): void { this.done(); }

  readonly hooks: ReportHooks = {
    noData: async () => {
      this.report.hasData = false;
      return this.cancel('Report_NoData');
    },
    format: async e => {
      this.report.band = e;
      this.report.page = e.page;
      this.report.pages = e.pages;
      return !(await this.cancel(`${reportSectionObject(e.sectionId)}_Format`, 1));
    },
    print: async e => {
      this.report.band = e;
      return !(await this.cancel(`${reportSectionObject(e.sectionId)}_Print`, 1));
    },
    page: async e => {
      this.report.page = e.page;
      this.report.pages = e.pages;
      if (this.hasProc('Report_Page')) await this.fire('Report_Page', []);
    },
  };
}
