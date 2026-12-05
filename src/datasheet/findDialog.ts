// Find and Replace (Ctrl+F / Ctrl+H): a window that is NOT modal: it stays open next to the datasheet so Find Next can
// be repeated, with a Find tab and a Replace tab (Replace, Replace All).

import { createTitleBar, h } from '@vb/ui98/dom';
import { createCombo } from '@vb/ui98/combo';
import { messageBox98 } from '@vb/ui98/dialogs';
import { createTabs } from '@vb/ui98/tabs';
import type { FindMatch, FindOptions } from './datasheetData';

const MATCH_LABEL: Record<FindMatch, string> = { whole: 'Whole Field', any: 'Any Part of Field', start: 'Start of Field' };

/** What the dialog remembers between uses (in this session). */
const last: { what: string; repl: string; match: FindMatch; matchCase: boolean; wholeTable: boolean } = { what: '', repl: '', match: 'whole', matchCase: false, wholeTable: false };

export type FindRequest = Omit<FindOptions, 'field'> & { wholeTable: boolean };

/** What the dialog needs from the datasheet. */
export interface FindHost {
  /** The current field's caption and the current cell's text (the initial Find What). */
  fieldLabel(): string;
  initialText(): string;
  canReplace(): boolean;
  /** Moves to the next match; false when there is none. */
  findNext(o: FindRequest): Promise<boolean>;
  /** Replaces in the current cell when it matches, then moves to the next match; false when there is none. */
  replace(o: FindRequest, repl: string): Promise<boolean>;
  /** Replaces in every matching cell: how many. */
  replaceAll(o: FindRequest, repl: string): Promise<number>;
  /** Gives the keyboard back to the datasheet. */
  focusGrid(): void;
  /** The window was closed. */
  onClose(): void;
}

export interface FindWindow { show(tab: 'find' | 'replace'): void; close(): void }

export function openFindWindow(doc: Document, host: FindHost): FindWindow {
  const what = h('input', { type: 'text', class: 'ds-find-what' }) as HTMLInputElement;
  const repl = h('input', { type: 'text', class: 'ds-find-what' }) as HTMLInputElement;
  const lookIn = createCombo({ items: [host.fieldLabel(), 'Whole table'], value: last.wholeTable ? 'Whole table' : host.fieldLabel() });
  const match = createCombo({ items: Object.values(MATCH_LABEL), value: MATCH_LABEL[last.match] });
  const matchCase = h('input', { type: 'checkbox', id: 'ds-find-case', checked: last.matchCase }) as HTMLInputElement;
  what.value = host.initialText() || last.what;
  repl.value = last.repl;
  const replaceRow = [h('label', {}, 'Replace With:'), repl];
  const content = h('div', { class: 'ds-find' },
    h('label', {}, 'Find What:'), what,
    ...replaceRow,
    h('label', {}, 'Look In:'), lookIn.el,
    h('label', {}, 'Match:'), match.el,
    h('span'), h('span', { class: 'ds-find-case' }, matchCase, h('label', { for: 'ds-find-case' }, 'Match Case')));
  const request = (): FindRequest => {
    const m = (Object.keys(MATCH_LABEL) as FindMatch[]).find(k => MATCH_LABEL[k] === match.getValue()) ?? 'whole';
    Object.assign(last, { what: what.value, repl: repl.value, match: m, matchCase: matchCase.checked, wholeTable: lookIn.getValue() === 'Whole table' });
    return { what: what.value, match: m, matchCase: matchCase.checked, wholeTable: last.wholeTable };
  };
  const notFound = () => messageBox98(doc, { prompt: 'VibeDB finished searching the records. The search item was not found.', title: 'VibeDB', buttons: 64 });

  const findBtn = h('button', { type: 'button', class: 'default' }, 'Find Next') as HTMLButtonElement;
  const replBtn = h('button', { type: 'button' }, 'Replace') as HTMLButtonElement;
  const allBtn = h('button', { type: 'button' }, 'Replace All') as HTMLButtonElement;
  const closeBtn = h('button', { type: 'button' }, 'Close') as HTMLButtonElement;
  const buttons = h('div', { class: 'ds-find-buttons' }, findBtn, replBtn, allBtn, closeBtn);

  let busy = false;
  const guard = (fn: () => Promise<void>) => async () => {
    if (busy || !what.value) return;
    busy = true;
    try { await fn(); } finally { busy = false; }
  };
  findBtn.addEventListener('click', guard(async () => { if (!await host.findNext(request())) await notFound(); }));
  replBtn.addEventListener('click', guard(async () => { if (!await host.replace(request(), repl.value)) await notFound(); }));
  allBtn.addEventListener('click', guard(async () => {
    const n = await host.replaceAll(request(), repl.value);
    await messageBox98(doc, { prompt: n ? `${n} field(s) were replaced.` : 'VibeDB finished searching the records. The search item was not found.', title: 'VibeDB', buttons: 64 });
  }));

  // both tabs show the same form (Replace adds two controls and two buttons)
  const tabs = createTabs([{ label: 'Find', content }, { label: 'Replace', content }], { onSelect: () => sync() });
  const body = h('div', { class: 'ds-find-body' }, tabs.el, buttons);
  function sync(): void {
    const rep = tabs.selected === 1 && host.canReplace();
    for (const el of replaceRow) (el as HTMLElement).style.display = rep ? '' : 'none';
    replBtn.style.display = allBtn.style.display = rep ? '' : 'none';
    title.text.textContent = rep ? 'Replace' : 'Find';
  }

  const title = createTitleBar('Find', { onClose: () => close() });
  const win = h('div', { class: 'window ds-findwin', role: 'dialog' }, title.bar, h('div', { class: 'window-body' }, body));
  win.style.cssText = 'position:fixed;z-index:50;left:120px;top:90px;';
  title.bar.addEventListener('mousedown', e => {
    if (e.button !== 0 || (e.target as Element).closest('.title-bar-controls')) return;
    e.preventDefault();
    const x0 = win.offsetLeft, y0 = win.offsetTop, sx = e.clientX, sy = e.clientY;
    const move = (ev: MouseEvent) => { win.style.left = `${x0 + ev.clientX - sx}px`; win.style.top = `${Math.max(0, y0 + ev.clientY - sy)}px`; };
    const up = () => { doc.removeEventListener('mousemove', move, true); doc.removeEventListener('mouseup', up, true); };
    doc.addEventListener('mousemove', move, true);
    doc.addEventListener('mouseup', up, true);
  });
  win.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'Enter' && (e.target as Element).tagName !== 'BUTTON') { e.preventDefault(); findBtn.click(); }
  });
  closeBtn.addEventListener('click', () => close());
  doc.body.append(win);

  function close(): void {
    if (!win.isConnected) return;
    win.remove();
    host.focusGrid();
    host.onClose();
  }
  return {
    show(tab) {
      tabs.select(tab === 'replace' ? 1 : 0);
      sync();
      what.focus();
      what.select();
    },
    close,
  };
}
