// Filter By Form: a blank one-row grid with a criteria box per field and "Look for" / "Or" tabs at the bottom (each Or
// tab is another set of criteria; a record passes when it fits all the criteria of any tab). Apply Filter, Remove
// Filter, Cancel.

import { h } from '@vb/ui98/dom';
import { showDialog98 } from '@vb/ui98/dialogs';
import type { FormCriteria } from './filterForm';

export interface FormField { name: string; caption: string }
export type FormResult = { action: 'apply'; tabs: FormCriteria[] } | { action: 'remove' } | null;

/** `initial`: the criteria of the filter in force (one entry per tab); `current`: the field that gets the keyboard. */
export async function showFilterForm(doc: Document, fields: FormField[], initial: FormCriteria[], current: string): Promise<FormResult> {
  const tabs: FormCriteria[] = initial.length ? initial.map(t => ({ ...t })) : [{}];
  let sel = 0;
  const inputs = new Map<string, HTMLInputElement>();
  const row = h('div', { class: 'ds-ffm-row' });
  const strip = h('div', { class: 'ds-ffm-tabs' });
  const save = () => { for (const [name, el] of inputs) tabs[sel][name] = el.value; };
  const showTab = (i: number, focus?: string) => {
    save();
    sel = i;
    inputs.clear();
    row.replaceChildren(...fields.map(f => {
      const el = h('input', { type: 'text', class: 'ds-ffm-input', value: tabs[sel][f.name] ?? '', 'aria-label': f.caption, ...(f.name === focus ? { 'data-autofocus': '' } : {}) }) as HTMLInputElement;
      inputs.set(f.name, el);
      return h('div', { class: 'ds-ffm-col' }, h('div', { class: 'ds-ffm-head' }, f.caption), el);
    }));
    renderStrip();
    const f = inputs.get(focus ?? '');
    if (f) { f.focus(); f.select(); }
  };
  // the tabs, then an empty "Or" tab that starts another set of criteria when clicked
  const renderStrip = () => {
    const tab = (label: string, selected: boolean, onclick: () => void) => {
      const b = h('button', { type: 'button', class: `ds-ffm-tab${selected ? ' selected' : ''}` }, label);
      b.addEventListener('click', onclick);
      return b;
    };
    strip.replaceChildren(...tabs.map((_, k) => tab(k === 0 ? 'Look for' : 'Or', k === sel, () => showTab(k))),
      tab('Or', false, () => { save(); tabs.push({}); showTab(tabs.length - 1); }));
  };
  showTab(0, current);
  const grid = h('div', { class: 'ds-ffm-grid' }, row);
  const content = h('div', { class: 'ds-ffm' }, grid, strip);
  const result = await showDialog98(doc, {
    title: 'Filter by Form', content, resizable: true, placeKey: 'ds-filter-form',
    buttons: [
      { label: 'Apply Filter', value: 'apply', default: true },
      { label: 'Remove Filter', value: 'remove' },
      { label: 'Cancel', value: 'cancel', cancel: true },
    ],
  });
  if (result === 'remove') return { action: 'remove' };
  if (result !== 'apply') return null;
  save();
  return { action: 'apply', tabs: tabs.filter(t => Object.values(t).some(v => v.trim() !== '')) };
}
