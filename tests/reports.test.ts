import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { vdbApiOver } from '../src/backend/vdbApi';
import { VdbFile } from '../src/db/vdbFile';
import { SchemaStore } from '../src/schema/schemaStore';
import { QueryStore } from '../src/query/queryStore';
import { createVibeTraders } from '../src/demo/vibeTraders';
import { NodeSqliteDb } from './support/nodeSqliteDb';
import { dateFrom, type VBValue } from '@vb/lang/values';
import {
  defaultGroup, groupFooterId, groupHeaderId, newReport, parseReport, reportSection, serializeReport, syncGroupSections,
  type ReportDef,
} from '../src/reports/reportModel';
import { groupKey, layoutReport, type Prim, type ReportData, type ReportPage } from '../src/reports/engine';
import { fetchReportData } from '../src/reports/reportData';
import { buildReport } from '../src/reports/build';
import { reportPdf } from '../src/reports/pdf';
import { wrapText } from '../src/reports/textMetrics';
import { openReportPreview } from '../src/reports/preview';
import type { FormControlType, FormPropValue } from '../src/forms/formModel';

const texts = (p: ReportPage) => p.prims.filter((x): x is Extract<Prim, { k: 'text' }> => x.k === 'text').map(t => t.lines.join('\n'));
const allTexts = (pages: ReportPage[]) => pages.flatMap(texts);

let n = 0;
function add(def: ReportDef, type: FormControlType, section: string, top: number, props: Record<string, FormPropValue>, o: { name?: string; height?: number; width?: number; left?: number } = {}) {
  def.controls.push({ id: `t${++n}`, name: o.name ?? `C${n}`, type, section, parentId: null, left: o.left ?? 0, top, width: o.width ?? 3000, height: o.height ?? 255, props });
}

function data(cols: string[], rows: VBValue[][]): ReportData {
  return { columns: cols.map(name => ({ name })), rows };
}

const SALES = data(['Cat', 'Item', 'Amt'], [
  ['B', 'b1', 5], ['A', 'a1', 1], ['A', 'a2', 2], ['B', 'b2', 7], ['A', 'a3', 3], ['C', 'c1', 10],
]);

function grouped(): ReportDef {
  const def = newReport();
  def.groups = [{ ...defaultGroup('Cat'), groupFooter: true }];
  syncGroupSections(def);
  def.props.OrderBy = 'Item DESC';
  def.props.OrderByOn = true;
  add(def, 'TextBox', groupHeaderId(0), 0, { ControlSource: 'Cat' });
  add(def, 'TextBox', 'detail', 0, { ControlSource: 'Item' });
  add(def, 'TextBox', 'detail', 0, { ControlSource: 'Amt', RunningSum: 'group' }, { left: 3000, name: 'RunG' });
  add(def, 'TextBox', 'detail', 0, { ControlSource: 'Amt', RunningSum: 'all' }, { left: 6000, name: 'RunA' });
  add(def, 'TextBox', groupFooterId(0), 0, { ControlSource: '="Total " & [Cat] & ": " & Sum([Amt]) & " / " & Count(*)' });
  add(def, 'TextBox', 'reportFooter', 0, { ControlSource: '="Grand " & Sum([Amt]) & " avg " & Avg([Amt]) & " max " & Max([Amt])' }, { width: 8000 });
  reportSection(def, 'reportFooter')!.enabled = true;
  return def;
}

describe('report model', () => {
  it('defaults and round trip', () => {
    const def = newReport();
    expect(def.sections.map(s => s.id)).toEqual(['reportHeader', 'pageHeader', 'detail', 'pageFooter', 'reportFooter']);
    def.groups = [defaultGroup('A'), { ...defaultGroup('B'), groupFooter: true, groupHeader: false }];
    syncGroupSections(def);
    expect(def.sections.map(s => s.id)).toEqual(['reportHeader', 'pageHeader', 'groupHeader0', 'groupHeader1', 'detail', 'groupFooter1', 'groupFooter0', 'pageFooter', 'reportFooter']);
    expect(reportSection(def, 'groupHeader1')!.enabled).toBe(false);
    expect(reportSection(def, 'groupFooter1')!.enabled).toBe(true);
    const back = parseReport(serializeReport(def));
    expect(back).toEqual(def);
  });
  it('fills missing properties and drops controls of missing sections', () => {
    const r = parseReport(JSON.stringify({ props: { Caption: 'X', page: { orientation: 'landscape' } }, controls: [{ id: 'a', name: 'A', type: 'Label', section: 'groupHeader3', left: 0, top: 0, width: 1, height: 1, props: {} }] }));
    expect(r.props.Caption).toBe('X');
    expect(r.props.page).toMatchObject({ orientation: 'landscape', paperSize: 1, marginLeft: 1440 });
    expect(r.controls).toEqual([]);
    expect(r.groups).toEqual([]);
    expect(() => parseReport('[]')).toThrow();
  });
});

describe('report engine', () => {
  it('group breaks, sorting, running sums and aggregates', () => {
    const lay = layoutReport(grouped(), SALES);
    expect(lay.pages).toHaveLength(1);
    expect(allTexts(lay.pages)).toEqual([
      'A', 'a3', '3', '3', 'a2', '5', '5', 'a1', '6', '6', 'Total A: 6 / 3',
      'B', 'b2', '7', '13', 'b1', '12', '18', 'Total B: 12 / 2',
      'C', 'c1', '10', '28', 'Total C: 10 / 1',
      'Grand 28 avg 4.66666666666667 max 10',
    ]);
  });

  it('page numbers in two passes, page header and footer on every page', () => {
    const def = newReport();
    add(def, 'Label', 'pageHeader', 0, { Caption: 'Header' });
    add(def, 'TextBox', 'detail', 0, { ControlSource: 'Item' });
    add(def, 'TextBox', 'pageFooter', 0, { ControlSource: '="Page " & [Page] & " of " & [Pages]' });
    const rows = Array.from({ length: 100 }, (_, i) => [`row${i}`]);
    const lay = layoutReport(def, data(['Item'], rows));
    // Letter, 1" margins: 12960 - 480 - 480 = 12000 twips: 33 rows of 360 twips a page
    expect(lay.pages.length).toBe(4);
    lay.pages.forEach((p, i) => {
      expect(texts(p)[0]).toBe('Header');
      expect(texts(p).at(-1)).toBe(`Page ${i + 1} of 4`);
    });
    expect(allTexts(lay.pages).filter(t => t.startsWith('row'))).toHaveLength(100);
  });

  it('Force New Page and Keep Together', () => {
    const def = grouped();
    reportSection(def, groupHeaderId(0))!.forceNewPage = 'before';
    let lay = layoutReport(def, SALES);
    expect(lay.pages).toHaveLength(3);
    expect(texts(lay.pages[1])[0]).toBe('B');

    // keep together: a group that does not fit on the rest of the page moves to the next one
    const kt = grouped();
    reportSection(kt, 'detail')!.height = 3000;
    const rows: VBValue[][] = [['A', 'a1', 1], ['A', 'a2', 1], ['A', 'a3', 1], ['B', 'b1', 1], ['B', 'b2', 1]];
    lay = layoutReport(kt, data(['Cat', 'Item', 'Amt'], rows));
    const pageOfB = lay.pages.findIndex(p => texts(p).includes('B'));
    const without = texts(lay.pages[pageOfB]).indexOf('B');
    kt.groups[0].keepTogether = 'whole';
    const lay2 = layoutReport(kt, data(['Cat', 'Item', 'Amt'], rows));
    const page2 = lay2.pages.findIndex(p => texts(p).includes('B'));
    expect(without).toBeGreaterThan(0);
    expect(texts(lay2.pages[page2])[0]).toBe('B');
    expect(texts(lay2.pages[page2])).toContain('b2');
  });

  it('Can Grow wraps text and moves the controls below', () => {
    const def = newReport();
    add(def, 'TextBox', 'detail', 0, { ControlSource: 'Memo', CanGrow: true }, { width: 1500 });
    add(def, 'TextBox', 'detail', 300, { ControlSource: '="below"' });
    reportSection(def, 'detail')!.height = 600;
    const long = 'The quick brown fox jumps over the lazy dog and keeps running far away';
    const lay = layoutReport(def, data(['Memo'], [[long], ['short']]));
    const prims = lay.pages[0].prims.filter((x): x is Extract<Prim, { k: 'text' }> => x.k === 'text');
    expect(prims[0].lines.length).toBeGreaterThan(2);
    expect(prims[0].lines.join(' ')).toBe(long);
    expect(prims[1].y - prims[0].y).toBeGreaterThan(300);
    // the second record starts below the grown first one
    expect(prims[2].y).toBeGreaterThan(prims[1].y + 255);
    expect(wrapText('aaaa bbbb', 100000, { name: 'Arial', size: 10, bold: false, italic: false, underline: false })).toEqual(['aaaa bbbb']);
  });

  it('Hide Duplicates, Group On prefix / year / interval, #Error', () => {
    const def = newReport();
    add(def, 'TextBox', 'detail', 0, { ControlSource: 'Cat', HideDuplicates: true });
    add(def, 'TextBox', 'detail', 0, { ControlSource: '=1/0' }, { left: 3000 });
    const lay = layoutReport(def, data(['Cat'], [['A'], ['A'], ['B']]));
    expect(allTexts(lay.pages)).toEqual(['A', '#Error', '#Error', 'B', '#Error']);
    expect(groupKey('Apple', { ...defaultGroup(), groupOn: 'prefix', groupInterval: 1 })).toBe('a');
    expect(groupKey(dateFrom(2025, 7, 3), { ...defaultGroup(), groupOn: 'year' })).toBe(2025);
    expect(groupKey(dateFrom(2025, 5, 3), { ...defaultGroup(), groupOn: 'qtr' })).toBe(2025 * 4 + 1);
    expect(groupKey(57, { ...defaultGroup(), groupOn: 'interval', groupInterval: 10 })).toBe(50);
  });

  it('NoData hook cancels', () => {
    const lay = layoutReport(grouped(), data(['Cat', 'Item', 'Amt'], []), { hooks: { noData: () => true } });
    expect(lay.pages).toHaveLength(0);
    expect(layoutReport(grouped(), data(['Cat', 'Item', 'Amt'], [])).pages).toHaveLength(1);
  });
});

describe('wizard output', () => {
  it('builds a stepped report with summaries and percent of total', () => {
    const def = buildReport({
      title: 'Sales', recordSource: 'S', layout: 'stepped', groups: [{ field: { name: 'Cat', type: 'text' } }],
      fields: [{ name: 'Item', type: 'text' }, { name: 'Amt', type: 'currency' }],
      summary: [{ field: 'Amt', fns: ['sum', 'max'] }], percent: true,
    });
    expect(def.groups).toHaveLength(1);
    expect(reportSection(def, groupFooterId(0))!.enabled).toBe(true);
    const lay = layoutReport(def, data(['Cat', 'Item', 'Amt'], SALES.rows));
    const t = allTexts(lay.pages);
    expect(t).toContain('Sales');
    expect(t).toContain("Summary for 'Cat' = A (3 detail records)");
    expect(t).toContain('$6.00');
    expect(t).toContain('21.43%');   // 6 / 28
    expect(t).toContain('Grand Total');
    expect(t).toContain('$28.00');
    expect(t.some(x => /^Page 1 of 1$/.test(x))).toBe(true);
    const pdf = reportPdf(lay, 'Sales');
    expect(pdf.startsWith('%PDF-1.4')).toBe(true);
    expect(pdf).toMatch(/startxref\n\d+\n%%EOF\n$/);
    // every byte is ASCII
    expect(/^[\x00-\x7f]*$/.test(pdf)).toBe(true);
  });

  it('AutoReport columnar and tabular', () => {
    const cols = buildReport({ title: 'T', recordSource: 'T', layout: 'columnar', fields: [{ name: 'A', type: 'text' }, { name: 'B', type: 'number' }] });
    const lay = layoutReport(cols, data(['A', 'B'], [['x', 1], ['y', 2]]));
    expect(allTexts(lay.pages)).toEqual(expect.arrayContaining(['A', 'x', 'B', '1', 'y', '2']));
    const tab = buildReport({ title: 'T', recordSource: 'T', layout: 'tabular', fields: [{ name: 'A', type: 'text' }] });
    expect(tab.groups).toEqual([]);
    expect(tab.controls.some(c => c.section === 'pageHeader' && c.props.Caption === 'A')).toBe(true);
  });
});

describe('preview window', () => {
  it('shows pages, navigates and zooms', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const def = newReport();
    add(def, 'TextBox', 'detail', 0, { ControlSource: 'Item' });
    const lay = layoutReport(def, data(['Item'], Array.from({ length: 80 }, (_, i) => [`r${i}`])));
    const pv = openReportPreview({ mdiHost: host, title: 'R', layout: lay });
    expect(host.querySelectorAll('.rp-page')).toHaveLength(1);
    expect(host.querySelector('.rp-of')!.textContent).toBe(`of ${lay.pages.length}`);
    pv.goTo(2);
    expect(host.querySelector<HTMLElement>('.rp-page')!.dataset.page).toBe('2');
    pv.setPagesShown(2);
    expect(host.querySelectorAll('.rp-page')).toHaveLength(2);
    pv.setZoom(100);
    expect(host.querySelector<HTMLSelectElement>('.rp-zoom')!.value).toBe('100');
    expect(host.textContent).toContain('r40');
    pv.win.close();
    host.remove();
  });
});

describe('Vibe Traders reports', () => {
  let dir: string, vdb: VdbFile, schema: SchemaStore, queries: QueryStore;
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-rep-'));
    vdb = await VdbFile.open(vdbApiOver(new NodeSqliteDb()), path.join(dir, 'vt.vdb'));
    await createVibeTraders(vdb);
    schema = new SchemaStore(vdb);
    queries = new QueryStore(vdb, schema);
  }, 60000);
  afterAll(async () => { await vdb.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const run = async (name: string, where?: string) => {
    const def = parseReport((await vdb.getObject('report', name))!.data);
    return layoutReport(def, await fetchReportData({ vdb, schema, queries }, def, where));
  };

  it('has the three reports', async () => {
    expect((await vdb.objects('report')).map(o => o.name)).toEqual(['Invoice', 'Product List', 'Sales by Customer']);
  });

  it('Product List groups by category', async () => {
    const lay = await run('Product List');
    const t = allTexts(lay.pages);
    expect(t[0]).toBe('Product List');
    expect(t).toContain('Category');
    expect(lay.pages.length).toBeGreaterThan(1);
    expect(t.some(x => x.startsWith('$'))).toBe(true);
  });

  it('Sales by Customer has group totals and a grand total', async () => {
    const lay = await run('Sales by Customer');
    const t = allTexts(lay.pages);
    expect(t.filter(x => x.startsWith('Summary for'))).toHaveLength(90);
    expect(t).toContain('Grand Total');
    expect(t.filter(x => x.endsWith('%')).length).toBe(90);
    expect(t.some(x => x.startsWith('#'))).toBe(false);
    const n = lay.pages.length;
    expect(texts(lay.pages[n - 1])).toContain(`Page ${n} of ${n}`);
    expect(texts(lay.pages[0])).toContain(`Page 1 of ${n}`);
  });

  it('Invoice: one order per page with Page x of y', async () => {
    const lay = await run('Invoice', 'OrderID <= 5');
    expect(lay.pages).toHaveLength(5);
    expect(texts(lay.pages[0])).toContain('INVOICE');
    expect(allTexts(lay.pages).some(x => x.startsWith('#'))).toBe(false);
    expect(texts(lay.pages[4])).toContain('Page 5 of 5');
    const t = texts(lay.pages[0]);
    const sub = t[t.indexOf('Subtotal:') + 1], fr = t[t.indexOf('Freight:') + 1], tot = t[t.indexOf('Total:') + 1];
    const money = (s: string) => Number(s.replace(/[$,]/g, ''));
    expect(money(tot)).toBeCloseTo(money(sub) + money(fr), 2);
  });
});
