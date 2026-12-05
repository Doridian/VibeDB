// Unhide Columns: a checkbox per field, checked = shown. Resolves the names to hide, or null when cancelled.

import { h } from '@vb/ui98/dom';
import { showDialog98 } from '@vb/ui98/dialogs';

export interface ColumnChoice { caption: string; name: string; shown: boolean }

export async function showColumnsDialog(doc: Document, columns: ColumnChoice[]): Promise<string[] | null> {
  const boxes = columns.map((c, i) => h('input', { type: 'checkbox', id: `ds-col-${i}`, checked: c.shown }) as HTMLInputElement);
  const list = h('div', { class: 'ds-columns' }, ...columns.map((c, i) => h('div', { class: 'ds-columns-row' }, boxes[i], h('label', { for: `ds-col-${i}` }, c.caption))));
  const result = await showDialog98(doc, {
    title: 'Unhide Columns',
    content: h('div', {}, h('div', {}, 'Column:'), list),
    buttonsSide: true,
    buttons: [{ label: 'Close', value: 'close', default: true, cancel: true }],
  });
  void result;
  const hidden = columns.filter((_, i) => !boxes[i].checked).map(c => c.name);
  // never hide everything
  return hidden.length >= columns.length ? null : hidden;
}
