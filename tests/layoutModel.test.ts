import { describe, expect, it } from 'vitest';
import { allTables, defaultSize, directTables, HEAD_H, joinRoute, LayoutModel, ROW_H, rowY } from '../src/relationships/layoutModel';
import type { Relationship } from '../src/schema/relationshipTypes';

const rel = (name: string, table: string, foreignTable: string): Relationship => ({
  name, table, foreignTable, fields: [{ field: 'ID', foreignField: 'ID' }], enforce: false, cascadeUpdate: false, cascadeDelete: false, joinType: 1,
});

describe('placement', () => {
  it('puts new lists on a grid without overlap', () => {
    const m = new LayoutModel();
    const a = m.add('A', 3).box, b = m.add('B', 3).box, c = m.add('C', 30).box;
    expect(a.y).toBe(b.y);
    expect(b.x).toBeGreaterThanOrEqual(a.x + a.width);
    expect(c.x).toBeGreaterThanOrEqual(b.x + b.width);
    expect(c.height).toBe(defaultSize(30).height);
  });

  it('skips slots taken by lists the user placed', () => {
    const m = new LayoutModel([{ name: 'A', x: 12, y: 12, width: 150, height: 80 }]);
    expect(m.add('B', 2).box.x).toBeGreaterThan(12 + 150);
  });

  it('does not add a table twice, and is case-insensitive', () => {
    const m = new LayoutModel();
    m.add('Orders', 2);
    expect(m.add('orders', 2).added).toBe(false);
    expect(m.boxes).toHaveLength(1);
  });
});

describe('dirty tracking', () => {
  it('flags moves, adds, hides and clears; markSaved resets; retain is silent', () => {
    const m = new LayoutModel([{ name: 'A', x: 0, y: 0, width: 100, height: 80 }, { name: 'B', x: 200, y: 0, width: 100, height: 80 }]);
    expect(m.dirty).toBe(false);
    m.retain(['A']);
    expect(m.boxes.map(b => b.name)).toEqual(['A']);
    expect(m.dirty).toBe(false);
    m.move('A', 5, 6);
    expect(m.dirty).toBe(true);
    m.markSaved();
    m.hide('A');
    expect(m.dirty).toBe(true);
    m.markSaved();
    m.clear();
    expect(m.dirty).toBe(false);
    expect(m.toLayout().tables).toEqual([]);
  });

  it('keeps a list inside the canvas and above a minimum size', () => {
    const m = new LayoutModel([{ name: 'A', x: 10, y: 10, width: 100, height: 80 }]);
    m.move('A', -50, -5);
    m.resize('A', 1, 1);
    expect(m.get('A')).toMatchObject({ x: 0, y: 0 });
    expect(m.get('A')!.width).toBeGreaterThan(1);
    expect(m.get('A')!.height).toBeGreaterThan(ROW_H);
  });
});

describe('related tables', () => {
  const rels = [rel('AB', 'A', 'B'), rel('CA', 'C', 'A'), rel('DD', 'D', 'D'), rel('BE', 'B', 'E')];
  it('directTables lists both sides, never itself', () => {
    expect(directTables(rels, 'A')).toEqual(['B', 'C']);
    expect(directTables(rels, 'D')).toEqual([]);
  });
  it('allTables lists every table once', () => {
    expect(allTables(rels)).toEqual(['A', 'B', 'C', 'D', 'E']);
  });
});

describe('join routes', () => {
  const left = { name: 'L', x: 0, y: 0, width: 100, height: 200 };
  const right = { name: 'R', x: 300, y: 40, width: 100, height: 200 };

  it('computes a row height from the list position', () => {
    expect(rowY(left, 0)).toBe(HEAD_H + ROW_H / 2);
    expect(rowY(left, 2)).toBe(HEAD_H + 2 * ROW_H + ROW_H / 2);
  });

  it('keeps the end inside the list when the row is scrolled out of view', () => {
    expect(rowY(left, 1, 500)).toBe(HEAD_H + ROW_H / 2);
    expect(rowY(left, 100)).toBeLessThan(left.y + left.height);
  });

  it('leaves through the facing sides', () => {
    const r = joinRoute({ box: left, row: 1 }, { box: right, row: 2 });
    expect(r.start).toMatchObject({ x: 100, y: rowY(left, 1), dir: 1 });
    expect(r.end).toMatchObject({ x: 300, y: rowY(right, 2), dir: -1 });
    expect(r.points[0]).toEqual({ x: 100, y: rowY(left, 1) });
    expect(r.points.at(-1)).toEqual({ x: 300, y: rowY(right, 2) });
  });

  it('mirrors when the primary list is on the right', () => {
    const r = joinRoute({ box: right, row: 1 }, { box: left, row: 1 });
    expect(r.start.dir).toBe(-1);
    expect(r.start.x).toBe(300);
    expect(r.end.x).toBe(100);
  });

  it('loops out the right side for overlapping lists and self joins', () => {
    const r = joinRoute({ box: left, row: 1 }, { box: left, row: 3 });
    expect(r.start.dir).toBe(1);
    expect(r.end.dir).toBe(1);
    const outX = r.points[1].x;
    expect(outX).toBeGreaterThan(100);
    expect(r.points[2].x).toBe(outX);
  });

  it('shortens the stubs of lists that are close together', () => {
    const near = { ...right, x: 108 };
    const r = joinRoute({ box: left, row: 1 }, { box: near, row: 1 });
    expect(r.points.every(p => p.x >= 100 && p.x <= 108)).toBe(true);
  });
});
