// The smaller dialogs of import and export: pick the objects to import from another database, and the Export Text options.

import { createCombo } from '@vb/ui98/combo';
import { h } from '@vb/ui98/dom';
import { showDialog98 } from '@vb/ui98/dialogs';
import { CheckList, checkbox, radio, textInput, topDialogButtons } from './dialogKit';
import { DATE_FORMATS, DEFAULT_EXPORT, type CsvExportOptions, type DateFormat } from './exportData';

export interface PickItem { key: string; label: string; detail?: string; group?: string }

/**
 * "Import Objects": a list with check marks, Select All / Deselect All. Resolves with the keys of the checked items
 * (at least one), or null when cancelled.
 */
export async function pickItems(doc: Document, o: { title: string; text: string; items: PickItem[]; preselect?: boolean }): Promise<string[] | null> {
  const list = new CheckList();
  list.setItems(o.items);
  if (o.preselect) list.setAll(true);
  const mk = (label: string, run: () => void) => {
    const b = h('button', { type: 'button' }, label) as HTMLButtonElement;
    b.addEventListener('click', run);
    return b;
  };
  let ok: HTMLButtonElement | undefined;
  const sync = () => { if (ok) ok.disabled = list.selected.length === 0; };
  list.onChange = sync;
  const content = h('div', { class: 'ie', style: 'height:320px;width:440px' },
    h('div', { class: 'ie-text' }, o.text),
    h('div', { class: 'ie-cols' }, list.el,
      h('div', { class: 'ie-side' }, mk('Select All', () => list.setAll(true)), mk('Deselect All', () => list.setAll(false)))));
  const shown = showDialog98(doc, {
    title: o.title, content, placeKey: 'ie-pick',
    buttons: [{ label: 'OK', value: 'ok', default: true }, { label: 'Cancel', value: 'cancel', cancel: true }],
  });
  ok = topDialogButtons(doc)[0];
  sync();
  const v = await shown;
  return v === 'ok' ? list.selected : null;
}

/** The Export Text options (delimiter, text qualifier, field names in the first row, date format). */
export async function askExportOptions(doc: Document, what: string, initial: CsvExportOptions = DEFAULT_EXPORT): Promise<CsvExportOptions | null> {
  const o = { ...initial };
  let kind: 'comma' | 'tab' | 'semicolon' | 'space' | 'other' = o.delimiter === '\t' ? 'tab' : o.delimiter === ';' ? 'semicolon' : o.delimiter === ' ' ? 'space' : 'comma';
  let other = '';
  const chars = { comma: ',', tab: '\t', semicolon: ';', space: ' ' } as const;
  const group = `ed${Math.random()}`;
  const set = (k: typeof kind) => { kind = k; o.delimiter = k === 'other' ? (other[0] ?? ',') : chars[k]; };
  const otherIn = textInput('', v => { other = v.slice(0, 1); set('other'); otherRadio.input.checked = true; }, { testid: 'ie-export-other' });
  otherIn.classList.add('narrow');
  otherIn.maxLength = 1;
  const otherRadio = radio(group, 'Other:', false, () => set('other'));
  const qual = createCombo({ items: ['"', "'", '{none}'], value: o.qualifier || '{none}', onChange: v => { o.qualifier = v === '{none}' ? '' : v; } });
  qual.el.style.width = '70px';
  const date = createCombo({ items: DATE_FORMATS.map(f => f.label), value: DATE_FORMATS.find(f => f.value === o.dateFormat)!.label, onChange: v => { o.dateFormat = DATE_FORMATS.find(f => f.label === v)!.value as DateFormat; } });
  date.el.classList.add('wide');
  const names = checkbox('Include Field Names on First Row', o.fieldNames, v => { o.fieldNames = v; });
  const content = h('div', { class: 'ie', style: 'height:auto;width:440px' },
    h('div', { class: 'ie-text' }, `Export ${what} as delimited text.`),
    h('div', { class: 'ie-row' }, h('span', { class: 'ie-label' }, 'Delimiter:'),
      radio(group, 'Comma', kind === 'comma', () => set('comma')).el,
      radio(group, 'Tab', kind === 'tab', () => set('tab')).el,
      radio(group, 'Semicolon', kind === 'semicolon', () => set('semicolon')).el,
      radio(group, 'Space', kind === 'space', () => set('space')).el,
      otherRadio.el, otherIn),
    h('div', { class: 'ie-row' }, h('span', { class: 'ie-label' }, 'Text Qualifier:'), qual.el),
    h('div', { class: 'ie-row' }, h('span', { class: 'ie-label' }, 'Date Format:'), date.el),
    h('div', { class: 'ie-row' }, names.el));
  const v = await showDialog98(doc, {
    title: 'Export Text', content, placeKey: 'ie-export',
    buttons: [{ label: 'Export', value: 'ok', default: true }, { label: 'Cancel', value: 'cancel', cancel: true }],
  });
  return v === 'ok' ? o : null;
}
