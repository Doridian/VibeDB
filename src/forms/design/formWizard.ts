// The Form Wizard (pick a table or query and its fields, a layout, a title; then open the form) and the small "which
// table or query" dialog of AutoForm.

import { createCombo } from '@vb/ui98/combo';
import { h } from '@vb/ui98/dom';
import { messageBox98, showDialog98 } from '@vb/ui98/dialogs';
import type { QuerySource } from '../../query/queryTypes';
import type { DesignField, FormLayout } from './designOps';

export interface WizardApi {
  sources(): Promise<QuerySource[]>;
  fields(source: string): Promise<DesignField[]>;
}

export interface WizardResult {
  source: string;
  fields: DesignField[];
  layout: FormLayout;
  title: string;
  /** Open the form in Form view, or its design. */
  open: 'form' | 'design';
}

const label = (s: QuerySource) => `${s.kind === 'table' ? 'Table' : 'Query'}: ${s.name}`;

/** Runs the wizard; null when cancelled. */
export async function formWizard(doc: Document, api: WizardApi, initialSource?: string): Promise<WizardResult | null> {
  const sources = await api.sources();
  if (!sources.length) {
    await messageBox98(doc, { prompt: 'The database has no tables or queries to base a form on.', title: 'Form Wizard', buttons: 48 });
    return null;
  }
  const initial = sources.find(s => s.name.toLowerCase() === initialSource?.toLowerCase()) ?? sources[0];
  let source = initial.name;
  let all: DesignField[] = [];
  let chosen: DesignField[] = [];
  let step = 0;
  let layout: FormLayout = 'columnar';
  let open: 'form' | 'design' = 'form';

  // step 1: fields
  const available = h('select', { multiple: true, size: '9', class: 'fw-available', 'aria-label': 'Available Fields' }) as HTMLSelectElement;
  const selected = h('select', { multiple: true, size: '9', class: 'fw-selected', 'aria-label': 'Selected Fields' }) as HTMLSelectElement;
  const fill = () => {
    const taken = new Set(chosen.map(f => f.name));
    available.replaceChildren(...all.filter(f => !taken.has(f.name)).map(f => h('option', { value: f.name }, f.name)));
    selected.replaceChildren(...chosen.map(f => h('option', { value: f.name }, f.name)));
    sync();
  };
  const loadFields = async () => {
    all = await api.fields(source).catch(() => []);
    chosen = [];
    fill();
  };
  const combo = createCombo({
    items: sources.map(label), value: label(initial),
    onChange: v => { const s = sources.find(x => label(x) === v); if (s) { source = s.name; title.value = s.name; void loadFields(); } },
  });
  const move = (dir: 'add' | 'addAll' | 'remove' | 'removeAll') => {
    if (dir === 'addAll') chosen = [...chosen, ...all.filter(f => !chosen.includes(f))];
    else if (dir === 'removeAll') chosen = [];
    else if (dir === 'add') {
      const names = new Set([...available.selectedOptions].map(o => o.value) || []);
      if (!names.size && available.options.length) names.add(available.options[0].value);
      chosen = [...chosen, ...all.filter(f => names.has(f.name))];
    } else {
      const names = new Set([...selected.selectedOptions].map(o => o.value));
      chosen = chosen.filter(f => !names.has(f.name));
    }
    fill();
  };
  available.addEventListener('dblclick', () => move('add'));
  selected.addEventListener('dblclick', () => move('remove'));
  const mv = (text: string, dir: Parameters<typeof move>[0], title: string) => {
    const b = h('button', { type: 'button', title, 'aria-label': title }, text);
    b.addEventListener('click', () => move(dir));
    return b;
  };
  const step1 = h('div', { class: 'fw-step' },
    h('div', {}, 'Which fields do you want on your form? You can choose from more than one table or query.'),
    h('div', { class: 'fw-row' }, h('label', {}, 'Tables/Queries:'), combo.el),
    h('div', { class: 'fw-lists' },
      h('div', { style: { display: 'flex', flexDirection: 'column', flex: '1' } }, h('div', {}, 'Available Fields:'), available),
      h('div', { class: 'fw-moves' }, mv('>', 'add', 'Add'), mv('>>', 'addAll', 'Add All'), mv('<', 'remove', 'Remove'), mv('<<', 'removeAll', 'Remove All')),
      h('div', { style: { display: 'flex', flexDirection: 'column', flex: '1' } }, h('div', {}, 'Selected Fields:'), selected)));

  // step 2: layout
  const radio = (name: string, value: string, text: string, checked: boolean, on: () => void) => {
    const r = h('input', { type: 'radio', name, value, id: `fw-${name}-${value}`, checked }) as HTMLInputElement;
    r.addEventListener('change', () => { if (r.checked) on(); });
    return h('div', { class: 'fw-row' }, r, h('label', { for: r.id }, text));
  };
  const step2 = h('div', { class: 'fw-step' },
    h('div', {}, 'What layout would you like for your form?'),
    h('div', { class: 'fw-layouts' },
      radio('layout', 'columnar', 'Columnar', true, () => { layout = 'columnar'; }),
      radio('layout', 'tabular', 'Tabular', false, () => { layout = 'tabular'; }),
      radio('layout', 'datasheet', 'Datasheet', false, () => { layout = 'datasheet'; })));

  // step 3: title and what next
  const title = h('input', { type: 'text', class: 'fw-title', value: source, 'aria-label': 'Title' }) as HTMLInputElement;
  const step3 = h('div', { class: 'fw-step' },
    h('div', {}, 'What title do you want for your form?'), title,
    h('div', {}, 'Do you want to open the form or modify the form\'s design?'),
    radio('open', 'form', 'Open the form to view or enter information.', true, () => { open = 'form'; }),
    radio('open', 'design', 'Modify the form\'s design.', false, () => { open = 'design'; }));

  const steps = [step1, step2, step3];
  const content = h('div', { class: 'fw' }, step1);
  const buttons = () => [...(content.closest('.window')?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
  const btn = (text: string) => buttons().find(b => b.textContent === text);
  function sync() {
    const back = btn('< Back'), next = btn('Next >'), finish = btn('Finish');
    if (back) back.disabled = step === 0;
    if (next) next.disabled = step === steps.length - 1 || !chosen.length;
    if (finish) finish.disabled = !chosen.length;
  }
  const go = (d: number) => {
    step = Math.max(0, Math.min(steps.length - 1, step + d));
    content.replaceChildren(steps[step]);
    sync();
  };
  await loadFields();
  queueMicrotask(sync);
  const r = await showDialog98(doc, {
    title: 'Form Wizard',
    content,
    buttons: [
      { label: 'Cancel', value: 'cancel', cancel: true },
      { label: '< Back', value: 'back', action: () => go(-1) },
      { label: 'Next >', value: 'next', action: () => go(1) },
      { label: 'Finish', value: 'finish', default: true },
    ],
  });
  if (r !== 'finish' || !chosen.length) return null;
  return { source, fields: chosen, layout, title: title.value.trim() || source, open };
}

/** AutoForm without a selected table or query: which one. Null when cancelled. */
export async function chooseSource(doc: Document, sources: QuerySource[]): Promise<string | null> {
  if (!sources.length) {
    await messageBox98(doc, { prompt: 'The database has no tables or queries to base a form on.', title: 'AutoForm', buttons: 48 });
    return null;
  }
  const combo = createCombo({ items: sources.map(label), value: label(sources[0]) });
  const r = await showDialog98(doc, {
    title: 'AutoForm: Columnar',
    content: h('div', { class: 'fw-step', style: { minHeight: '0', width: '300px' } },
      h('div', {}, 'Choose the table or query where the object\'s data comes from:'), combo.el),
    buttons: [{ label: 'OK', value: 'ok', default: true }, { label: 'Cancel', value: 'cancel', cancel: true }],
  });
  if (r !== 'ok') return null;
  return sources.find(s => label(s) === combo.getValue())?.name ?? null;
}
