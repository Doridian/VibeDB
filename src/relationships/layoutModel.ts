// DOM-free model of the Relationships window: where each table's field list sits, and where a join line runs between
// two fields. The window draws what this computes, so geometry can be tested without a browser.

import type { Relationship, RelationshipLayout } from '../schema/relationshipTypes';

/** Height of a list's title bar plus its frame above the first row, and of one row. The stylesheet uses the same numbers. */
export const HEAD_H = 20;
export const ROW_H = 15;
const FRAME = 2;
const STUB = 12;
const MIN_W = 70;
const MIN_H = HEAD_H + 2 * ROW_H + FRAME;

const DEFAULT_W = 150;
const MAX_DEFAULT_ROWS = 9;
const GAP = 30;
const MARGIN = 12;
const COLUMNS = 4;

/** `name` is what the list's title shows; `table` is the real table when it is a further copy of one ("Customers_1", for self-joins). */
export interface ListBox { name: string; table?: string; x: number; y: number; width: number; height: number }
export interface Point { x: number; y: number }

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The size a new list gets: its "*" row and fields, up to nine rows, then it scrolls. */
export function defaultSize(fieldCount: number): { width: number; height: number } {
  const rows = Math.min(fieldCount + 1, MAX_DEFAULT_ROWS);
  return { width: DEFAULT_W, height: HEAD_H + rows * ROW_H + FRAME };
}

const overlaps = (a: ListBox, b: ListBox) =>
  a.x < b.x + b.width + GAP / 2 && b.x < a.x + a.width + GAP / 2 && a.y < b.y + b.height + GAP / 2 && b.y < a.y + a.height + GAP / 2;

/** The first free slot of a grid that fits `size`, scanning left to right, top to bottom. */
export function freeSlot(existing: ListBox[], size: { width: number; height: number }): Point {
  const cellW = DEFAULT_W + GAP;
  const cellH = HEAD_H + MAX_DEFAULT_ROWS * ROW_H + FRAME + GAP;
  for (let i = 0; ; i++) {
    const at = { x: MARGIN + (i % COLUMNS) * cellW, y: MARGIN + Math.floor(i / COLUMNS) * cellH };
    if (!existing.some(b => overlaps(b, { name: '', ...at, ...size }))) return at;
  }
}

/** The tables `table` is directly related to (either side), without itself. */
export function directTables(rels: Relationship[], table: string): string[] {
  const out: string[] = [];
  for (const r of rels) {
    const other = same(r.table, table) ? r.foreignTable : same(r.foreignTable, table) ? r.table : null;
    if (other && !same(other, table) && !out.some(o => same(o, other))) out.push(other);
  }
  return out;
}

/** Every table that is in a relationship. */
export function allTables(rels: Relationship[]): string[] {
  const out: string[] = [];
  for (const r of rels) for (const t of [r.table, r.foreignTable]) if (!out.some(o => same(o, t))) out.push(t);
  return out;
}

/** Which lists are on the canvas, and where. `dirty` is set by anything the user changes, cleared by markSaved. */
export class LayoutModel {
  readonly boxes: ListBox[];
  private changed = false;

  constructor(initial: ListBox[] = []) {
    this.boxes = initial.map(b => ({ ...b }));
  }

  get dirty(): boolean { return this.changed; }
  markSaved(): void { this.changed = false; }

  get(name: string): ListBox | undefined { return this.boxes.find(b => same(b.name, name)); }

  /** Shows `name` in the first free place; a table already shown is left where it is. Returns the box and whether it is new. */
  add(name: string, fieldCount: number): { box: ListBox; added: boolean } {
    const have = this.get(name);
    if (have) return { box: have, added: false };
    const size = defaultSize(fieldCount);
    const box = { name, ...freeSlot(this.boxes, size), ...size };
    this.boxes.push(box);
    this.changed = true;
    return { box, added: true };
  }

  /** The real table a list stands for. */
  tableOf(name: string): string {
    const b = this.get(name);
    return b?.table ?? b?.name ?? name;
  }

  /** The lists showing `table` (the table itself first, then its copies). */
  boxesOf(table: string): ListBox[] {
    return this.boxes.filter(b => same(b.table ?? b.name, table)).sort((a, b) => Number(!!a.table) - Number(!!b.table));
  }

  /** A further copy of `table` ("Customers_1", "Customers_2" ...), for a relationship of the table with itself. */
  addCopy(table: string, fieldCount: number): ListBox {
    let n = 1;
    while (this.get(`${table}_${n}`)) n++;
    const size = defaultSize(fieldCount);
    const box: ListBox = { name: `${table}_${n}`, table, ...freeSlot(this.boxes, size), ...size };
    this.boxes.push(box);
    this.changed = true;
    return box;
  }

  move(name: string, x: number, y: number): void {
    const b = this.get(name);
    if (!b) return;
    b.x = Math.max(0, Math.round(x));
    b.y = Math.max(0, Math.round(y));
    this.changed = true;
  }

  resize(name: string, width: number, height: number): void {
    const b = this.get(name);
    if (!b) return;
    b.width = Math.max(MIN_W, Math.round(width));
    b.height = Math.max(MIN_H, Math.round(height));
    this.changed = true;
  }

  hide(name: string): void {
    const i = this.boxes.findIndex(b => same(b.name, name));
    if (i < 0) return;
    this.boxes.splice(i, 1);
    this.changed = true;
  }

  /** Removes the lists that are not in `keep` (tables that are gone); not a user change. */
  retain(keep: string[]): void {
    for (let i = this.boxes.length - 1; i >= 0; i--) if (!keep.some(k => same(k, this.boxes[i].table ?? this.boxes[i].name))) this.boxes.splice(i, 1);
  }

  clear(): void {
    if (!this.boxes.length) return;
    this.boxes.length = 0;
    this.changed = true;
  }

  toLayout(): RelationshipLayout {
    return { tables: this.boxes.map(b => ({ ...b })) };
  }

  /** The extent of all lists, for sizing the scrollable canvas. */
  extent(): { width: number; height: number } {
    return { width: Math.max(0, ...this.boxes.map(b => b.x + b.width)) + MARGIN, height: Math.max(0, ...this.boxes.map(b => b.y + b.height)) + MARGIN };
  }
}

/** The y of the middle of a row (0 is the "*" row) of a list scrolled by `scroll`, kept inside the list's visible rows. */
export function rowY(box: ListBox, row: number, scroll = 0): number {
  const top = box.y + HEAD_H;
  const y = top + row * ROW_H + ROW_H / 2 - scroll;
  return Math.min(box.y + box.height - FRAME - 1, Math.max(top + ROW_H / 2, y));
}

export interface JoinEnd { box: ListBox; row: number; scroll?: number }

export interface JoinRoute {
  /** The polyline from the primary field to the related one. */
  points: Point[];
  /** Where the "1" / "∞" markers go (just outside each list, above the line), and which way the line leaves. */
  start: Point & { dir: 1 | -1 };
  end: Point & { dir: 1 | -1 };
}

/**
 * A line leaves a list through its left or right side, whichever faces the other list; when the lists overlap
 * horizontally (or it is the same list) both ends leave on the right and the line loops around outside.
 */
export function joinRoute(a: JoinEnd, b: JoinEnd): JoinRoute {
  const ay = rowY(a.box, a.row, a.scroll), by = rowY(b.box, b.row, b.scroll);
  const aRight = a.box.x + a.box.width, bRight = b.box.x + b.box.width;
  let da: 1 | -1, db: 1 | -1;
  if (aRight <= b.box.x) { da = 1; db = -1; }
  else if (bRight <= a.box.x) { da = -1; db = 1; }
  else { da = 1; db = 1; }
  const ax = da > 0 ? aRight : a.box.x, bx = db < 0 ? b.box.x : bRight;

  let points: Point[];
  if (da !== db) {
    const mid = (ax + bx) / 2;
    const reach = Math.min(STUB, Math.abs(bx - ax) / 2);
    const xa = ax + da * reach, xb = bx + db * reach;
    points = reach < STUB ? [{ x: ax, y: ay }, { x: mid, y: ay }, { x: mid, y: by }, { x: bx, y: by }]
      : [{ x: ax, y: ay }, { x: xa, y: ay }, { x: xb, y: by }, { x: bx, y: by }];
  } else {
    const out = da > 0 ? Math.max(ax, bx) + STUB : Math.min(ax, bx) - STUB;
    points = [{ x: ax, y: ay }, { x: out, y: ay }, { x: out, y: by }, { x: bx, y: by }];
  }
  return { points, start: { x: ax, y: ay, dir: da }, end: { x: bx, y: by, dir: db } };
}
