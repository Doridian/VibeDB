// The small dialogs of the Query Design view: Show Table, the target table of Make-Table / Append, and Query Properties.

import { createCombo } from '@vb/ui98/combo';
import { h } from '@vb/ui98/dom';
import { showDialog98 } from '@vb/ui98/dialogs';
import type { QuerySource } from '../queryTypes';

type Tab = 'Tables' | 'Queries' | 'Both';

/** Show Table: Tables / Queries / Both tabs over one list; pick (Ctrl / Shift for several) and Add, as often as wanted, then Close. */
export async function showTableDialog(doc: Document, sources: QuerySource[], add: (names: string[]) => void): Promise<void> {
  const list = h('select', { multiple: true, size: '10', class: 'qd-show-list', 'data-autofocus': '' });
  const tabs = new Map<Tab, HTMLButtonElement>();
  const fill = (tab: Tab) => {
    list.replaceChildren(...sources.filter(s => tab === 'Both' || (tab === 'Tables') === (s.kind === 'table')).map(s => h('option', { value: s.name }, s.name)));
    for (const [t, b] of tabs) b.classList.toggle('qd-tab-on', t === tab);
  };
  for (const t of ['Tables', 'Queries', 'Both'] as const) {
    const b = h('button', { type: 'button', class: 'qd-tab', dataset: { tab: t } }, t) as HTMLButtonElement;
    b.addEventListener('click', () => fill(t));
    tabs.set(t, b);
  }
  fill('Tables');
  const addSelected = () => {
    const names = [...list.selectedOptions].map(o => o.value);
    if (names.length) add(names);
  };
  list.addEventListener('dblclick', addSelected);
  await showDialog98(doc, {
    title: 'Show Table',
    content: h('div', { class: 'qd-dlg' }, h('div', { class: 'qd-tabs' }, ...tabs.values()), list),
    buttons: [{ label: 'Add', value: 'add', action: addSelected }, { label: 'Close', value: 'close', default: true, cancel: true }],
  });
}

/** The table a Make-Table query creates or an Append query adds to; null when cancelled. */
export async function targetTableDialog(doc: Document, kind: 'maketable' | 'append', tables: string[], current: string): Promise<string | null> {
  const make = kind === 'maketable';
  const combo = createCombo({ items: tables, value: current, editable: true });
  combo.el.querySelector('input')?.setAttribute('data-autofocus', '');
  const r = await showDialog98(doc, {
    title: make ? 'Make Table' : 'Append',
    content: h('div', { class: 'qd-dlg' }, h('div', {}, 'Table Name:'), combo.el),
    buttons: [{ label: 'OK', value: 'ok', default: true }, { label: 'Cancel', value: 'cancel', cancel: true }],
  });
  const name = combo.getValue().trim();
  return r === 'ok' && name ? name : null;
}

export interface QueryProps { unique: boolean; top: string }

/** Query Properties: Unique Values and Top Values; null when cancelled. */
export async function propertiesDialog(doc: Document, current: QueryProps): Promise<QueryProps | null> {
  const unique = h('input', { type: 'checkbox', id: 'qd-unique', checked: current.unique, 'data-autofocus': '' });
  const top = createCombo({ items: ['All', '5', '25', '100', '5%', '25%'], value: current.top || 'All', editable: true });
  const r = await showDialog98(doc, {
    title: 'Query Properties',
    content: h('div', { class: 'qd-dlg' },
      h('div', {}, unique, h('label', { for: 'qd-unique' }, 'Unique Values')),
      h('div', {}, 'Top Values:'), top.el),
    buttons: [{ label: 'OK', value: 'ok', default: true }, { label: 'Cancel', value: 'cancel', cancel: true }],
  });
  return r === 'ok' ? { unique: unique.checked, top: top.getValue() } : null;
}
