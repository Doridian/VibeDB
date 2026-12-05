// The dropdown of a lookup cell: the list's rows in columns as wide as Column Widths say (hidden columns left out), in
// the body-level popup layer so the datasheet's scrolling never clips it.

import { h } from '@vb/ui98/dom';
import { showFloating, type Floating } from '@vb/ui98/floating';
import type { DbValue } from '../backend/vdbApi';
import type { LookupList } from './lookup';

export interface LookupDropdown {
  /** Moves the highlighted row by `delta`. */
  move(delta: number): void;
  /** Picks the highlighted row (if any) and closes. */
  pick(): void;
  close(): void;
}

const text = (v: DbValue): string => (v === null || typeof v === 'object' ? '' : String(v));

/** Opens the list under `anchor`; `current` is the text the cell has; `onPick` gets the shown text of the chosen row. */
export function openLookupDropdown(anchor: HTMLElement, l: LookupList, current: string, onPick: (text: string) => void, onClose: () => void): LookupDropdown {
  const visible = l.widths.map((w, i) => (w === 0 ? -1 : i)).filter(i => i >= 0);
  const cols = visible.length ? visible : [l.shown];
  let hot = l.rows.findIndex(r => text(r[l.shown]).toLowerCase() === current.trim().toLowerCase());
  const rowEls = l.rows.map((r, i) => {
    const el = h('div', { class: 'ds-lk-row' }, ...cols.map(c => h('span', { class: 'ds-lk-cell', style: l.widths[c] ? { width: `${l.widths[c]}px` } : {} }, text(r[c]))));
    el.addEventListener('mousedown', e => { e.preventDefault(); hot = i; pick(); });
    return el;
  });
  const list = h('div', { class: 'ds-lk-list' }, ...rowEls);
  let floating: Floating | null = showFloating(anchor, list, { onClose: () => { floating = null; onClose(); } });

  const mark = () => {
    rowEls.forEach((el, i) => el.classList.toggle('selected', i === hot));
    // the list's own scrollTop: scrollIntoView could scroll the datasheet too, which closes the popup
    const el = rowEls[hot];
    if (!el) return;
    if (el.offsetTop < list.scrollTop) list.scrollTop = el.offsetTop;
    else if (el.offsetTop + el.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = el.offsetTop + el.offsetHeight - list.clientHeight;
  };
  mark();
  function pick() {
    const r = l.rows[hot];
    floating?.close();
    if (r) onPick(text(r[l.shown]));
  }
  return {
    move(delta) {
      hot = Math.max(0, Math.min(l.rows.length - 1, hot + delta));
      mark();
    },
    pick,
    close: () => floating?.close(),
  };
}
