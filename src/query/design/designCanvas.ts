// The upper pane of the Design view: a field list per table (title, "*", fields, primary key bold) that can be moved
// and resized, and a join line for every join, drawn with an arrow when it includes all rows of one side. Dragging a
// field onto another list's field joins them; dragging it into the grid (or double-clicking it) adds it as a column.

import { h } from '@vb/ui98/dom';
import { popupMenu } from '@vb/ui98/popup';
import { joinRoute, type ListBox } from '../../relationships/layoutModel';
import type { SourceField } from '../queryTypes';
import type { DesignModel } from './designModel';
import { same, type DesignJoin } from './designTypes';

const SVG_NS = 'http://www.w3.org/2000/svg';

export interface CanvasHost {
  readonly model: DesignModel;
  fields(alias: string): SourceField[];
  /** A field (or "*") was dragged out of a list: onto the grid at `column` (undefined = after the last) or double-clicked (`dblclick`). */
  addToGrid(alias: string, field: string, column: number | undefined): void;
  editJoin(join: DesignJoin): void;
  /** The design changed (a join, a list moved or removed). */
  changed(): void;
}

const svgEl = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string> = {}): SVGElementTagNameMap[K] => {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};

const box = (t: { alias: string; x: number; y: number; width: number; height: number }): ListBox => ({ name: t.alias, x: t.x, y: t.y, width: t.width, height: t.height });

export class DesignCanvas {
  readonly el: HTMLElement;
  private readonly surface: HTMLElement;
  private readonly lines: SVGSVGElement;
  private readonly lists = new Map<string, HTMLElement>();
  private selectedJoin: DesignJoin | null = null;
  private selectedList: string | null = null;
  private readonly doc: Document;

  constructor(private readonly host: CanvasHost, doc: Document) {
    this.doc = doc;
    this.lines = svgEl('svg', { class: 'rel-lines' });
    this.surface = h('div', { class: 'rel-surface' }, this.lines);
    this.el = h('div', { class: 'qd-canvas', tabindex: '0' }, this.surface);
    this.el.addEventListener('mousedown', e => {
      this.el.focus();
      const t = e.target as Element;
      if (t === this.el || t === this.surface || t.closest('svg')) this.select(null, null);
    });
    this.el.addEventListener('keydown', e => { if (e.key === 'Delete') this.deleteSelected(); });
  }

  private get model(): DesignModel { return this.host.model; }

  private select(list: string | null, join: DesignJoin | null): void {
    this.selectedList = list;
    this.selectedJoin = join;
    for (const [alias, el] of this.lists) el.classList.toggle('rel-sel', list !== null && alias === list.toLowerCase());
    this.drawLines();
  }

  private deleteSelected(): void {
    if (this.selectedJoin) this.model.removeJoin(this.selectedJoin);
    else if (this.selectedList) this.model.removeTable(this.selectedList);
    else return;
    this.selectedJoin = this.selectedList = null;
    this.render();
    this.host.changed();
  }

  render(): void {
    for (const el of this.lists.values()) el.remove();
    this.lists.clear();
    for (const t of this.model.data.tables) {
      const el = this.listEl(t.alias);
      this.lists.set(t.alias.toLowerCase(), el);
      this.surface.append(el);
    }
    this.drawLines();
  }

  private listEl(alias: string): HTMLElement {
    const t = this.model.table(alias)!;
    const fields = this.host.fields(alias);
    const row = (name: string, cls = '') => {
      const r = h('div', { class: `rel-field ${cls}`, dataset: { field: name } }, name);
      r.addEventListener('mousedown', e => this.startFieldDrag(e, alias, name));
      r.addEventListener('dblclick', () => this.host.addToGrid(alias, name, undefined));
      return r;
    };
    const body = h('div', { class: 'rel-list-body' }, row('*'), ...fields.map(f => row(f.name, f.primaryKey ? 'rel-key' : '')));
    body.addEventListener('scroll', () => this.drawLines());
    const title = h('div', { class: 'rel-list-title', title: t.source }, alias);
    title.addEventListener('mousedown', e => this.startMove(e, alias));
    const grip = h('div', { class: 'rel-grip' });
    grip.addEventListener('mousedown', e => this.startResize(e, alias));
    const el = h('div', { class: 'rel-list', dataset: { table: alias } }, title, body, grip);
    el.addEventListener('mousedown', () => this.select(alias, null));
    el.addEventListener('contextmenu', e => {
      e.preventDefault();
      this.select(alias, null);
      popupMenu(this.doc, e.clientX, e.clientY, [{ label: 'Remove Table', action: () => this.deleteSelected() }]);
    });
    this.place(el, t);
    el.classList.toggle('rel-sel', this.selectedList !== null && same(this.selectedList, alias));
    return el;
  }

  private place(el: HTMLElement, t: { x: number; y: number; width: number; height: number }): void {
    Object.assign(el.style, { left: `${t.x}px`, top: `${t.y}px`, width: `${t.width}px`, height: `${t.height}px` });
  }

  // -- join lines ------------------------------------------------------------------------------------------------------

  private drawLines(): void {
    const tables = this.model.data.tables;
    const w = Math.max(0, ...tables.map(t => t.x + t.width)) + 12, hgt = Math.max(0, ...tables.map(t => t.y + t.height)) + 12;
    for (const s of [this.surface.style, this.lines.style]) { s.width = `${w}px`; s.height = `${hgt}px`; }
    this.surface.style.minWidth = this.surface.style.minHeight = '100%';
    this.lines.replaceChildren(...this.model.data.joins.flatMap(j => this.joinEl(j) ?? []));
  }

  private end(alias: string, field: string): { box: ListBox; row: number; scroll: number } | null {
    const t = this.model.table(alias);
    if (!t) return null;
    const i = this.host.fields(alias).findIndex(f => same(f.name, field));
    const body = this.lists.get(alias.toLowerCase())?.querySelector<HTMLElement>('.rel-list-body');
    return { box: box(t), row: i + 1, scroll: body?.scrollTop ?? 0 };
  }

  private joinEl(j: DesignJoin): SVGGElement | null {
    const a = this.end(j.left, j.leftField), b = this.end(j.right, j.rightField);
    if (!a || !b) return null;
    const route = joinRoute(a, b);
    const d = route.points.map((p, i) => `${i ? 'L' : 'M'}${p.x} ${p.y}`).join(' ');
    const g = svgEl('g', { class: `rel-link${j === this.selectedJoin ? ' rel-selected' : ''}`, 'data-type': String(j.type) });
    g.append(svgEl('path', { class: 'rel-line', d }), svgEl('path', { class: 'rel-line-hit', d }));
    if (j.type === 2) g.append(this.arrow(route.end));
    if (j.type === 3) g.append(this.arrow(route.start));
    const hit = g.querySelector('.rel-line-hit')!;
    hit.addEventListener('mousedown', e => { e.stopPropagation(); this.select(null, j); });
    hit.addEventListener('dblclick', () => this.host.editJoin(j));
    return g;
  }

  /** A filled triangle whose tip touches the list: the side whose rows are all included. */
  private arrow(at: { x: number; y: number; dir: 1 | -1 }): SVGPolygonElement {
    const bx = at.x + at.dir * 9;
    return svgEl('polygon', { class: 'qd-arrow', points: `${at.x},${at.y} ${bx},${at.y - 4} ${bx},${at.y + 4}` });
  }

  // -- mouse -----------------------------------------------------------------------------------------------------------

  private track(e: MouseEvent, move: (dx: number, dy: number) => void, done?: (up: MouseEvent) => void): void {
    e.preventDefault();
    const x0 = e.clientX, y0 = e.clientY;
    const onMove = (ev: MouseEvent) => move(ev.clientX - x0, ev.clientY - y0);
    const onUp = (ev: MouseEvent) => {
      this.doc.removeEventListener('mousemove', onMove, true);
      this.doc.removeEventListener('mouseup', onUp, true);
      done?.(ev);
    };
    this.doc.addEventListener('mousemove', onMove, true);
    this.doc.addEventListener('mouseup', onUp, true);
  }

  private startMove(e: MouseEvent, alias: string): void {
    const t = this.model.table(alias);
    if (e.button !== 0 || !t) return;
    const { x, y } = t;
    this.track(e, (dx, dy) => {
      this.model.moveTable(alias, x + dx, y + dy);
      this.place(this.lists.get(alias.toLowerCase())!, t);
      this.drawLines();
    }, () => this.host.changed());
  }

  private startResize(e: MouseEvent, alias: string): void {
    const t = this.model.table(alias);
    if (e.button !== 0 || !t) return;
    e.stopPropagation();
    this.select(alias, null);
    const { width, height } = t;
    this.track(e, (dx, dy) => {
      this.model.resizeTable(alias, width + dx, height + dy);
      this.place(this.lists.get(alias.toLowerCase())!, t);
      this.drawLines();
    }, () => this.host.changed());
  }

  /** Released on a field of another list: a join (from the dragged field's table); on the grid: a column. */
  private startFieldDrag(e: MouseEvent, alias: string, field: string): void {
    if (e.button !== 0) return;
    this.track(e, () => undefined, up => {
      const target = up.target as Element | null;
      const over = target?.closest<HTMLElement>('.rel-field');
      const list = over?.closest<HTMLElement>('.rel-list');
      if (over && list) return this.joinTo(alias, field, list.dataset.table!, over.dataset.field!);
      const cell = target?.closest<HTMLElement>('[data-qd-col]');
      if (cell) this.host.addToGrid(alias, field, Number(cell.dataset.qdCol));
      else if (target?.closest('.qd-lower')) this.host.addToGrid(alias, field, undefined);
    });
  }

  private joinTo(alias: string, field: string, other: string, otherField: string): void {
    if (same(alias, other) || field === '*' || otherField === '*') return;
    const join: DesignJoin = { left: alias, leftField: field, right: other, rightField: otherField, type: 1 };
    if (!this.model.addJoin(join)) return;
    this.select(null, this.model.data.joins[this.model.data.joins.length - 1]);
    this.host.changed();
  }
}
