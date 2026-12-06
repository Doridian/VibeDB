// The engine's event seam: Format (cancel, live control properties, section Visible), Print, Page, NoData, with sync and
// async hooks; Page Break controls.
import { expect, it } from 'vitest';
import type { VBValue } from '@vb/lang/values';
import { defaultGroup, groupHeaderId, newReport, syncGroupSections, type ReportDef } from '../src/reports/reportModel';
import { layoutReport, layoutReportAsync, newLiveProps, type Prim, type ReportData, type ReportPage } from '../src/reports/engine';
import type { FormControlType, FormPropValue } from '../src/forms/formModel';

const texts = (p: ReportPage) => p.prims.filter((x): x is Extract<Prim, { k: 'text' }> => x.k === 'text').map(t => t.lines.join('\n'));
let n = 0;
function add(def: ReportDef, type: FormControlType, section: string, top: number, props: Record<string, FormPropValue>, name?: string) {
  def.controls.push({ id: `h${++n}`, name: name ?? `C${n}`, type, section, parentId: null, left: 0, top, width: 3000, height: 255, props });
}
const data = (rows: VBValue[][]): ReportData => ({ columns: [{ name: 'Cat' }, { name: 'Item' }, { name: 'Qty' }], rows });
const ROWS = data([['A', 'a1', 1], ['A', 'a2', 20], ['B', 'b1', 3]]);

function report(): ReportDef {
  const def = newReport();
  def.groups = [defaultGroup('Cat')];
  syncGroupSections(def);
  add(def, 'TextBox', groupHeaderId(0), 0, { ControlSource: 'Cat' });
  add(def, 'TextBox', 'detail', 0, { ControlSource: 'Item' }, 'ItemBox');
  add(def, 'Label', 'detail', 0, { Caption: 'x' }, 'Flag');
  return def;
}

it('Format cancels a band and sets control properties read for that band (async hooks)', async () => {
  const def = report();
  const live = newLiveProps();
  const flag = def.controls.find(c => c.name === 'Flag')!;
  const seen: string[] = [];
  const lay = await layoutReportAsync(def, ROWS, {
    live,
    hooks: {
      format: async e => {
        seen.push(`${e.sectionId}:${String(e.value('Item') ?? '')}`);
        if (e.sectionId !== 'detail') return;
        if (e.value('Item') === 'b1') return false;
        live.controls.set(flag.id, { Caption: Number(e.value('Qty')) > 5 ? 'many' : 'few', ForeColor: 255 });
      },
      page: async e => { seen.push(`page ${e.page}`); },
    },
  });
  const t = texts(lay.pages[0]);
  expect(t).toEqual(expect.arrayContaining(['a1', 'few', 'a2', 'many', 'B']));
  expect(t).not.toContain('b1');
  expect(seen).toContain('detail:a1');
  expect(seen[seen.length - 1]).toBe('page 1');
  const many = lay.pages[0].prims.find(p => p.k === 'text' && p.lines[0] === 'many') as Extract<Prim, { k: 'text' }>;
  expect(many.color).toBe(255);
});

it('a section made invisible by event code is skipped; Print false keeps the space but draws nothing', () => {
  const def = report();
  const live = newLiveProps();
  const lay = layoutReport(def, ROWS, {
    live,
    hooks: {
      format: e => { if (e.sectionId === groupHeaderId(0)) live.sections.set('detail', { visible: e.value('Cat') === 'A' }); },
      print: e => (e.sectionId === 'detail' && e.value('Item') === 'a2' ? false : undefined),
    },
  });
  const t = texts(lay.pages[0]);
  expect(t).toContain('a1');
  expect(t).not.toContain('a2');
  expect(t).not.toContain('b1');
  const y = (s: string) => (lay.pages[0].prims.find(p => p.k === 'text' && p.lines[0] === s) as Extract<Prim, { k: 'text' }>).y;
  expect(y('B') - y('a1')).toBe(2 * 360);   // a2's space stays
});

it('NoData through an async hook cancels; a Page Break control starts a new page after its band', async () => {
  expect((await layoutReportAsync(report(), data([]), { hooks: { noData: async () => true } })).pages).toEqual([]);
  const def = report();
  def.sections.find(s => s.id === groupHeaderId(0))!.height = 600;
  def.controls.push({ id: 'pb', name: 'PageBreak1', type: 'PageBreak', section: groupHeaderId(0), parentId: null, left: 0, top: 500, width: 0, height: 0, props: {} });
  const lay = layoutReport(def, ROWS);
  // A | a1 a2 B | b1
  expect(lay.pages.map(texts)).toEqual([expect.arrayContaining(['A']), expect.arrayContaining(['a1', 'a2', 'B']), expect.arrayContaining(['b1'])]);
});
