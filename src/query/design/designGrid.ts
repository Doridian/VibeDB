// The lower pane of the Design view: the QBE grid. One column per field, with the rows the query type shows (Field,
// Table, Total, Update To / Append To, Sort, Show, Crosstab, Criteria and the "or" rows) and a selector bar on top.

import { createCombo, type Combo } from '@vb/ui98/combo';
import { h } from '@vb/ui98/dom';
import { popupMenu } from '@vb/ui98/popup';
import { CROSSTAB_ROLES, gridRows, totalOps, type DesignModel, type GridRow } from './designModel';
import type { GridColumn, SortOrder, TotalOp } from './designTypes';

let showIds = 0;

export interface GridHost {
  readonly model: DesignModel;
  /** "Customers.Name" ... for the Field combos. */
  fieldChoices(): string[];
  fieldsOf(alias: string): string[];
  /** A cell changed; `structural` when the rows or columns on screen change (a new "or" row, a new column ...). */
  changed(structural: boolean): void;
}

const MIN_COLUMNS = 8;
const LABELS: Record<GridRow | 'or', string> = {
  field: 'Field:', table: 'Table:', total: 'Total:', updateTo: 'Update To:', appendTo: 'Append To:', sort: 'Sort:', show: 'Show:',
  crosstab: 'Crosstab:', criteria: 'Criteria:', or: 'or:',
};
const SORTS: SortOrder[] = ['', 'Ascending', 'Descending'];

export class DesignGrid {
  readonly el: HTMLElement;
  private selected = new Set<number>();
  private readonly doc: Document;
  /** The Table and Total combos of each column, refreshed when its Field changes without rebuilding the grid. */
  private rendered = 0;
  private readonly tableCombos = new Map<number, Combo>();
  private readonly totalCombos = new Map<number, Combo>();

  constructor(private readonly host: GridHost, doc: Document) {
    this.doc = doc;
    this.el = h('div', { class: 'qd-grid-wrap', tabindex: '0' });
    this.el.addEventListener('keydown', e => this.onKey(e));
  }

  private get model(): DesignModel { return this.host.model; }

  /** The cell that has the focus, as "row:col" (so a rebuild can put the focus back). */
  private focusKey(): string | null {
    const cell = this.doc.activeElement?.closest<HTMLElement>('[data-cell]');
    return cell && this.el.contains(cell) ? cell.dataset.cell! : null;
  }

  render(): void {
    const key = this.focusKey();
    this.tableCombos.clear();
    this.totalCombos.clear();
    const d = this.model.data;
    const n = Math.max(d.columns.length + 1, MIN_COLUMNS);
    this.rendered = n;
    const cols = Array.from({ length: n }, (_, i) => i);
    const head = h('tr', { class: 'qd-selbar' }, h('th', { class: 'qd-corner' }), ...cols.map(i => this.selector(i)));
    const rows = gridRows(d).flatMap(r => (r === 'criteria' ? this.criteriaRows(cols) : [this.row(r, cols)]));
    this.el.replaceChildren(h('table', { class: 'qd-grid' }, head, ...rows));
    if (key) this.el.querySelector<HTMLElement>(`[data-cell="${key}"] input`)?.focus();
  }

  private selector(i: number): HTMLElement {
    const th = h('th', { class: `qd-colhead${this.selected.has(i) ? ' qd-colsel' : ''}`, dataset: { qdCol: String(i), col: String(i) } });
    th.addEventListener('mousedown', e => this.selectColumn(e, i));
    th.addEventListener('contextmenu', e => {
      e.preventDefault();
      if (!this.selected.has(i)) this.selected = new Set([i]);
      this.render();
      popupMenu(this.doc, e.clientX, e.clientY, [
        { label: 'Insert Columns', action: () => this.insertColumns() },
        { label: 'Delete Columns', action: () => this.deleteColumns() },
      ]);
    });
    return th;
  }

  private selectColumn(e: MouseEvent, i: number): void {
    if (e.button !== 0) return;
    this.el.focus();
    if (e.ctrlKey) this.selected.has(i) ? this.selected.delete(i) : this.selected.add(i);
    else if (e.shiftKey && this.selected.size) {
      const from = Math.min(...this.selected);
      this.selected = new Set(Array.from({ length: Math.abs(i - from) + 1 }, (_, k) => Math.min(i, from) + k));
    } else this.selected = new Set([i]);
    this.render();
  }

  private onKey(e: KeyboardEvent): void {
    if ((e.target as Element).closest('input')) return;
    if (e.key === 'Delete') this.deleteColumns();
    else if (e.key === 'Insert') this.insertColumns();
  }

  private insertColumns(): void {
    if (!this.selected.size) return;
    const at = Math.min(...this.selected);
    for (let k = 0; k < this.selected.size; k++) this.model.insertColumn(at);
    this.selected.clear();
    this.host.changed(true);
  }

  private deleteColumns(): void {
    if (!this.selected.size) return;
    this.model.deleteColumns([...this.selected]);
    this.selected.clear();
    this.host.changed(true);
  }

  // -- rows ------------------------------------------------------------------------------------------------------------

  private cell(row: string, i: number, content: HTMLElement): HTMLElement {
    return h('td', { class: 'qd-cell', dataset: { cell: `${row}:${i}`, row, qdCol: String(i), col: String(i) } }, content);
  }

  private row(r: GridRow, cols: number[]): HTMLElement {
    return h('tr', { class: `qd-row qd-row-${r}`, dataset: { row: r } }, h('th', { class: 'qd-rowhead' }, LABELS[r]), ...cols.map(i => this.cell(r, i, this.widget(r, i))));
  }

  private criteriaRows(cols: number[]): HTMLElement[] {
    const rows: HTMLElement[] = [];
    for (let k = 0; k < this.model.orRows() + 1; k++) {
      rows.push(h('tr', { class: 'qd-row qd-row-criteria', dataset: { row: k ? 'or' : 'criteria', or: String(k) } },
        h('th', { class: 'qd-rowhead' }, LABELS[k ? 'or' : 'criteria']),
        ...cols.map(i => this.cell(`criteria${k}`, i, this.text(this.model.data.columns[i]?.criteria[k] ?? '', v => {
          const grew = k >= this.model.orRows() && v.trim() !== '';
          this.model.setCriterion(i, k, v);
          this.host.changed(grew || this.columnsGrew());
        })))));
    }
    return rows;
  }

  private text(value: string, onChange: (v: string) => void): HTMLElement {
    const input = h('input', { type: 'text', class: 'qd-input', value });
    input.addEventListener('change', () => onChange(input.value));
    return input;
  }

  private combo(items: string[], value: string, editable: boolean, onChange: (v: string) => void): Combo {
    return createCombo({ items, value, editable, onChange });
  }

  private widget(r: GridRow, i: number): HTMLElement {
    const m = this.model;
    const c: GridColumn | undefined = m.data.columns[i];
    switch (r) {
      case 'field': {
        const items = ['', ...this.host.fieldChoices()];
        const combo = this.combo(items, c?.field ?? '', true, v => this.fieldChanged(i, v));
        return combo.el;
      }
      case 'table': {
        const combo = this.combo(['', ...m.data.tables.map(t => t.alias)], c?.table ?? '', false, v => { this.set(i, 'table', v); });
        this.tableCombos.set(i, combo);
        return combo.el;
      }
      case 'total': {
        const combo = this.combo(totalOps(m.data.kind), c ? c.total : 'Group By', false, v => this.set(i, 'total', v as TotalOp));
        this.totalCombos.set(i, combo);
        return combo.el;
      }
      case 'sort': return this.combo(SORTS, c?.sort ?? '', false, v => this.set(i, 'sort', v as SortOrder)).el;
      case 'crosstab': return this.combo([...CROSSTAB_ROLES], c?.crosstab ?? '', false, v => this.set(i, 'crosstab', v as GridColumn['crosstab'])).el;
      case 'show': {
        // the Win98 theme draws a checkbox on the label that follows it
        const id = `qd-show-${++showIds}`;
        const box = h('input', { type: 'checkbox', id, class: 'qd-show', checked: c?.show ?? true, disabled: !c?.field.trim() }) as HTMLInputElement;
        box.addEventListener('change', () => this.set(i, 'show', box.checked));
        return h('span', { class: 'qd-show-cell' }, box, h('label', { for: id }));
      }
      case 'updateTo': return this.text(c?.updateTo ?? '', v => this.set(i, 'updateTo', v));
      case 'appendTo': return this.text(c?.appendTo ?? '', v => this.set(i, 'appendTo', v));
      default: return h('span');
    }
  }

  private set<K extends 'table' | 'total' | 'sort' | 'show' | 'updateTo' | 'appendTo' | 'crosstab'>(i: number, key: K, v: GridColumn[K]): void {
    this.model.set(i, key, v);
    this.host.changed(this.columnsGrew());
  }

  private fieldChanged(i: number, text: string): void {
    this.model.setField(i, text, this.host.fieldsOf);
    const c = this.model.data.columns[i];
    this.tableCombos.get(i)?.setValue(c.table);
    this.totalCombos.get(i)?.setValue(c.total);
    this.host.changed(this.columnsGrew());
  }

  /** Filling the last blank column makes room for another one. */
  private columnsGrew(): boolean {
    return this.model.data.columns.length >= this.rendered;
  }
}
