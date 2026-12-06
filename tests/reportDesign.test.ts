// @vitest-environment jsdom
// Report Design: the design window with the report flavor (sections by id, report properties, Sorting and Grouping).
import { beforeEach, expect, it, vi } from 'vitest';
import { openFormDesign, type FormCodeLink, type FormDesignApi } from '../src/forms/design/formDesign';
import { REPORT_FLAVOR } from '../src/reports/design/reportFlavor';
import { sortingAndGrouping } from '../src/reports/design/sortingGrouping';
import { applyGrouping, defaultGroup, groupingLosses, newReport, parseReport, type ReportDef } from '../src/reports/reportModel';

let host: HTMLElement;
let store: Map<string, string>;
let opened: { name: string; code: string; proc?: { name: string; params: string } }[];

const api = (): FormDesignApi => ({
  sources: async () => [{ name: 'Products', kind: 'table' }],
  fields: async s => (s === 'Products' ? [{ name: 'ProductName', type: 'text' }, { name: 'CategoryID', type: 'number' }, { name: 'UnitPrice', type: 'currency' }] : []),
  load: async n => store.get(n) ?? null,
  save: async (n, json) => { store.set(n, json); },
  formNames: async () => [...store.keys()],
});
const code: FormCodeLink = { open: (name, c, proc) => { opened.push({ name, code: c, proc }); }, live: () => null, saved: () => {} };
const open = (name: string | null) => openFormDesign({ mdiHost: host, api: api(), name, offset: 0, code, flavor: REPORT_FLAVOR, onSaved: () => {}, onError: e => { throw e; } });

beforeEach(() => {
  host = document.createElement('div');
  document.body.replaceChildren(host);
  store = new Map();
  opened = [];
});

async function answer(label: string, text?: string): Promise<void> {
  await vi.waitFor(() => {
    const o = [...document.querySelectorAll('.dlg98-overlay')].pop();
    if (!o) throw new Error('no dialog');
    if (text !== undefined) { const i = o.querySelector('input'); if (!i) throw new Error('no input'); i.value = text; }
    const b = [...o.querySelectorAll('button')].find(x => x.textContent === label);
    if (!b) throw new Error(`no ${label}`);
    b.click();
  });
}

const sheetRow = (name: string) => document.querySelector<HTMLElement>(`.fd-sheet .fd-prop[data-prop="${name}"]`);

it('creates a report, groups it, drops a field into the group header, saves and reopens', async () => {
  const d = await open(null);
  expect(d.win.el.querySelector('.title-bar-text')!.textContent).toBe('Report1 : Report');
  // a blank report: page header, detail, page footer
  expect([...d.win.body.querySelectorAll('.fd-section')].map(e => (e as HTMLElement).dataset.section)).toEqual(['pageHeader', 'detail', 'pageFooter']);
  const def = d.def as unknown as ReportDef;
  d.change(() => { def.props.RecordSource = 'Products'; });
  await d.loadFields();
  expect(d.fieldNames).toContain('CategoryID');
  // Sorting and Grouping: CategoryID with a header
  d.change(() => applyGrouping(def, [{ group: { ...defaultGroup('CategoryID'), groupHeader: true } }]));
  expect([...d.win.body.querySelectorAll('.fd-bar-label')].map(e => e.textContent)).toEqual(['Page Header', 'CategoryID Header', 'Detail', 'Page Footer']);
  const made = (d as unknown as { addFields(n: string[], k: string, l: number, t: number): { section: string; props: Record<string, unknown> }[] }).addFields(['CategoryID'], 'groupHeader0', 1440, 60);
  expect(made.every(c => c.section === 'groupHeader0')).toBe(true);
  // the report look: Arial, transparent text box
  expect(made.find(c => (c as { type?: string }).type === 'TextBox')!.props).toMatchObject({ Font: { name: 'Arial' }, BackStyle: 'transparent' });
  const saving = d.save();
  await answer('OK', 'By Category');
  expect(await saving).toBe(true);
  const back = parseReport(store.get('By Category')!);
  expect(back.groups[0].controlSource).toBe('CategoryID');
  expect(back.controls.filter(c => c.section === 'groupHeader0')).toHaveLength(2);
  d.win.close();
  const again = await open('By Category');
  expect(again.win.body.querySelector('.fd-section[data-section="groupHeader0"]')!.querySelectorAll('.fd-ctl')).toHaveLength(2);
});

it('shows report properties and writes page setup and section properties', async () => {
  const d = await open(null);
  const sheet = (d as unknown as { sheet: { show(b: boolean): void; refresh(f: boolean): void } }).sheet;
  sheet.show(true);
  sheet.refresh(true);
  for (const n of ['RecordSource', 'PageHeader', 'Orientation', 'LeftMargin', 'OnNoData', 'OnPage']) expect(sheetRow(n), n).not.toBeNull();
  expect(sheetRow('DefaultView')).toBeNull();
  const def = d.def as unknown as ReportDef;
  const t = { kind: 'form' as const };
  const orient = REPORT_FLAVOR.propDefs(d.def, t).find(x => x.name === 'Orientation')!;
  expect(REPORT_FLAVOR.writeProp(d.def, t, orient, 'Landscape')).toBeNull();
  expect(def.props.page.orientation).toBe('landscape');
  const lm = REPORT_FLAVOR.propDefs(d.def, t).find(x => x.name === 'LeftMargin')!;
  REPORT_FLAVOR.writeProp(d.def, t, lm, '0.5"');
  expect(def.props.page.marginLeft).toBe(720);
  expect(REPORT_FLAVOR.readProp(d.def, t, lm)).toBe('0.5"');
  const st = { kind: 'section' as const, section: 'detail' };
  const fnp = REPORT_FLAVOR.propDefs(d.def, st).find(x => x.name === 'ForceNewPage')!;
  REPORT_FLAVOR.writeProp(d.def, st, fnp, 'After Section');
  expect(def.sections.find(s => s.id === 'detail')!.forceNewPage).toBe('after');
  expect(REPORT_FLAVOR.propDefs(d.def, st).map(x => x.name)).toEqual(expect.arrayContaining(['KeepTogether', 'CanGrow', 'OnFormat', 'OnPrint', 'OnRetreat']));
  // a text box: Running Sum and Hide Duplicates, no events
  const tb = (d as unknown as { createControl(t: string, k: string, r: object): { id: string } }).createControl('TextBox', 'detail', { left: 0, top: 0, width: 1440, height: 255 });
  const names = REPORT_FLAVOR.propDefs(d.def, { kind: 'controls', ids: [tb.id] }).map(x => x.name);
  expect(names).toEqual(expect.arrayContaining(['RunningSum', 'HideDuplicates', 'CanGrow', 'ControlSource']));
  expect(names).not.toContain('OnClick');
  expect(names).not.toContain('TabIndex');
});

it('event builders write the report signatures', async () => {
  store.set('R', JSON.stringify(newReport()));
  const d = await open('R');
  const build = (d as unknown as { buildEvent(p: object): Promise<void> }).buildEvent.bind(d);
  await build({ name: 'OnOpen', label: 'On Open', tab: 'event', kind: 'event' });
  await build({ name: 'OnNoData', label: 'On No Data', tab: 'event', kind: 'event' });
  await build({ name: 'OnPage', label: 'On Page', tab: 'event', kind: 'event' });
  (d as unknown as { selectSection(k: string): void }).selectSection('detail');
  await build({ name: 'OnFormat', label: 'On Format', tab: 'event', kind: 'event' });
  await build({ name: 'OnPrint', label: 'On Print', tab: 'event', kind: 'event' });
  expect(opened.map(o => `${o.proc!.name}(${o.proc!.params})`)).toEqual([
    'Report_Open(Cancel As Integer)', 'Report_NoData(Cancel As Integer)', 'Report_Page()',
    'Detail_Format(Cancel As Integer, FormatCount As Integer)', 'Detail_Print(Cancel As Integer, PrintCount As Integer)',
  ]);
  const def = d.def as unknown as ReportDef;
  expect(def.props.events.OnNoData).toBe('[Event Procedure]');
  expect(def.sections.find(s => s.id === 'detail')!.events.OnFormat).toBe('[Event Procedure]');
  expect(def.props.HasModule).toBe(true);
});

it('Sorting and Grouping moves, removes and adds levels with their sections', async () => {
  const def = newReport();
  applyGrouping(def, [{ group: { ...defaultGroup('A'), groupFooter: true } }, { group: defaultGroup('B') }]);
  def.controls.push({ id: 'x', name: 'X', type: 'Label', section: 'groupFooter0', parentId: null, left: 0, top: 0, width: 100, height: 100, props: {} } as never);
  def.controls.push({ id: 'y', name: 'Y', type: 'Label', section: 'groupHeader1', parentId: null, left: 0, top: 0, width: 100, height: 100, props: {} } as never);
  // the dialog: swap nothing, clear the first row (A goes; B becomes level 0)
  const p = sortingAndGrouping(document, def.groups, ['A', 'B']);
  const rows = [...document.querySelectorAll<HTMLInputElement>('.sg-field')];
  expect(rows[0].value).toBe('A');
  rows[0].value = '';
  await answer('OK');
  const out = (await p)!;
  expect(out).toEqual([{ group: expect.objectContaining({ controlSource: 'B' }), from: 1 }]);
  expect(groupingLosses(def, out)).toBe(1);
  applyGrouping(def, out);
  expect(def.groups.map(g => g.controlSource)).toEqual(['B']);
  expect(def.controls.map(c => [c.name, c.section])).toEqual([['Y', 'groupHeader0']]);
  expect(def.sections.map(s => s.id)).toContain('groupHeader0');
});
