// The Report Wizard: record source and fields; grouping levels (with priority and Group On); sort order and Summary
// Options (Sum / Avg / Min / Max per numeric field, Detail and Summary or Summary Only, percent of total); layout and
// orientation; style; title, then Print Preview or Design. Also the source picker of AutoReport.

import { h } from '@vb/ui98/dom';
import { messageBox98, showDialog98 } from '@vb/ui98/dialogs';
import type { QuerySource } from '../query/queryTypes';
import { STYLES, type BuildField, type BuildGroup, type BuildOptions, type ReportLayoutKind, type ReportStyle, type SummaryFn } from './build';
import type { GroupOn } from './reportModel';
import './reports.css';

export interface ReportWizardApi {
  sources(): Promise<QuerySource[]>;
  fields(source: string): Promise<BuildField[]>;
}

export interface ReportWizardResult {
  options: BuildOptions;
  open: 'preview' | 'design';
}

const label = (s: QuerySource) => `${s.kind === 'table' ? 'Table' : 'Query'}: ${s.name}`;
const numeric = (f: BuildField) => f.type === 'number' || f.type === 'currency';

function select(items: [string, string][], value: string, aria: string, onChange?: (v: string) => void): HTMLSelectElement {
  const s = h('select', { 'aria-label': aria }, ...items.map(([v, t]) => h('option', { value: v }, t))) as HTMLSelectElement;
  s.value = value;
  if (onChange) s.addEventListener('change', () => onChange(s.value));
  return s;
}

function radio(name: string, value: string, text: string, checked: boolean, on: () => void): HTMLElement {
  const r = h('input', { type: 'radio', name, value, id: `rw-${name}-${value}`, checked }) as HTMLInputElement;
  r.addEventListener('change', () => { if (r.checked) on(); });
  return h('div', { class: 'rw-row' }, r, h('label', { for: r.id }, text));
}

function check(id: string, text: string, checked: boolean, on: (v: boolean) => void): HTMLElement {
  const c = h('input', { type: 'checkbox', id, checked }) as HTMLInputElement;
  c.addEventListener('change', () => on(c.checked));
  return h('span', { class: 'rw-row' }, c, h('label', { for: id }, text));
}

/** Group On choices for a field's type. */
function groupOnChoices(f: BuildField): [string, string][] {
  if (f.type === 'datetime') return [['each', 'Normal'], ['year', 'Year'], ['qtr', 'Quarter'], ['month', 'Month'], ['week', 'Week'], ['day', 'Day']];
  if (numeric(f) || f.type === 'autonumber') return [['each', 'Normal'], ['interval:10', '10s'], ['interval:50', '50s'], ['interval:100', '100s'], ['interval:1000', '1000s']];
  return [['each', 'Normal'], ['prefix:1', '1st Letter'], ['prefix:2', '2 Initial Letters'], ['prefix:3', '3 Initial Letters']];
}

/** Runs the wizard; null when cancelled. */
export async function reportWizard(doc: Document, api: ReportWizardApi, initialSource?: string): Promise<ReportWizardResult | null> {
  const sources = await api.sources();
  if (!sources.length) {
    await messageBox98(doc, { prompt: 'The database has no tables or queries to base a report on.', title: 'Report Wizard', buttons: 48 });
    return null;
  }
  const initial = sources.find(s => s.name.toLowerCase() === initialSource?.toLowerCase()) ?? sources[0];
  let source = initial.name;
  let all: BuildField[] = [];
  let chosen: BuildField[] = [];
  let groups: { field: BuildField; on: string }[] = [];
  let sorts: { field: string; desc: boolean }[] = [{ field: '', desc: false }, { field: '', desc: false }, { field: '', desc: false }, { field: '', desc: false }];
  const summary = new Map<string, Set<SummaryFn>>();
  let summaryOnly = false;
  let percent = false;
  let layout: ReportLayoutKind = 'stepped';
  let orientation: 'portrait' | 'landscape' = 'portrait';
  let fitWidth = true;
  let style: ReportStyle = 'plain';
  let open: 'preview' | 'design' = 'preview';
  let step = 0;

  // -- step 1: fields --
  const available = h('select', { multiple: true, size: '10', 'aria-label': 'Available Fields' }) as HTMLSelectElement;
  const selected = h('select', { multiple: true, size: '10', 'aria-label': 'Selected Fields' }) as HTMLSelectElement;
  const title = h('input', { type: 'text', value: source, 'aria-label': 'Title', style: { width: '100%' } }) as HTMLInputElement;
  const fill = () => {
    const taken = new Set(chosen.map(f => f.name));
    available.replaceChildren(...all.filter(f => !taken.has(f.name)).map(f => h('option', { value: f.name }, f.name)));
    selected.replaceChildren(...chosen.map(f => h('option', { value: f.name }, f.name)));
    groups = groups.filter(g => chosen.includes(g.field));
    sync();
  };
  const loadFields = async () => {
    all = (await api.fields(source).catch(() => [])).filter(f => f.type !== 'ole');
    chosen = [];
    groups = [];
    summary.clear();
    fill();
  };
  const sourceSel = select(sources.map(s => [s.name, label(s)]), initial.name, 'Tables/Queries', v => { source = v; title.value = v; void loadFields(); });
  const move = (dir: 'add' | 'addAll' | 'remove' | 'removeAll') => {
    if (dir === 'addAll') chosen = [...chosen, ...all.filter(f => !chosen.includes(f))];
    else if (dir === 'removeAll') chosen = [];
    else if (dir === 'add') {
      const names = new Set([...available.selectedOptions].map(o => o.value));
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
  const mv = (text: string, title: string, on: () => void) => {
    const b = h('button', { type: 'button', title, 'aria-label': title }, text);
    b.addEventListener('click', on);
    return b;
  };
  const step1 = h('div', { class: 'rw' },
    h('div', {}, 'Which fields do you want on your report?'),
    h('div', { class: 'rw-row' }, h('label', {}, 'Tables/Queries:'), sourceSel),
    h('div', { class: 'rw-lists' },
      h('div', { class: 'rw-col' }, h('div', {}, 'Available Fields:'), available),
      h('div', { class: 'rw-moves' }, mv('>', 'Add', () => move('add')), mv('>>', 'Add All', () => move('addAll')), mv('<', 'Remove', () => move('remove')), mv('<<', 'Remove All', () => move('removeAll'))),
      h('div', { class: 'rw-col' }, h('div', {}, 'Selected Fields:'), selected)));

  // -- step 2: grouping levels --
  const groupFields = h('select', { multiple: true, size: '10', 'aria-label': 'Fields' }) as HTMLSelectElement;
  const groupList = h('div', { class: 'rw-col', style: { gap: '4px', border: '1px solid #808080', background: '#fff', padding: '4px', minHeight: '160px' } });
  const renderGroups = () => {
    const taken = new Set(groups.map(g => g.field.name));
    groupFields.replaceChildren(...chosen.filter(f => !taken.has(f.name)).map(f => h('option', { value: f.name }, f.name)));
    groupList.replaceChildren(...(groups.length ? groups.map((g, i) => h('div', { class: 'rw-row', style: { paddingLeft: `${i * 14}px` } },
      h('b', {}, g.field.name),
      select(groupOnChoices(g.field), g.on, `Group On ${g.field.name}`, v => { g.on = v; }))) : [h('div', { style: { color: '#808080' } }, '(no grouping)')]));
  };
  const step2 = h('div', { class: 'rw' },
    h('div', {}, 'Do you want to add any grouping levels? (up to 4; the first is the outermost)'),
    h('div', { class: 'rw-lists' },
      h('div', { class: 'rw-col' }, groupFields),
      h('div', { class: 'rw-moves' },
        mv('>', 'Add Grouping Level', () => { const f = chosen.find(x => x.name === groupFields.value) ?? chosen.find(x => !groups.some(g => g.field === x)); if (f && groups.length < 4) groups.push({ field: f, on: 'each' }); renderGroups(); }),
        mv('<', 'Remove Grouping Level', () => { groups.pop(); renderGroups(); }),
        mv('Priority ^', 'Move the last level up', () => { if (groups.length > 1) { const g = groups.pop()!; groups.splice(groups.length - 1, 0, g); } renderGroups(); }),
        mv('Priority v', 'Move the first level down', () => { if (groups.length > 1) { const g = groups.shift()!; groups.splice(1, 0, g); } renderGroups(); })),
      h('div', { class: 'rw-col' }, groupList)));

  // -- step 3: sort order and summary options --
  const sortBox = h('div', { class: 'rw-col rw-sorts', style: { gap: '4px' } });
  const summaryBox = h('div', { class: 'rw-summary' });
  const renderSorts = () => {
    const detail = chosen.filter(f => !groups.some(g => g.field === f));
    sortBox.replaceChildren(...sorts.map((s, i) => {
      const dir = h('button', { type: 'button', title: 'Ascending / Descending' }, s.desc ? 'Descending' : 'Ascending') as HTMLButtonElement;
      dir.addEventListener('click', () => { s.desc = !s.desc; dir.textContent = s.desc ? 'Descending' : 'Ascending'; });
      return h('div', { class: 'rw-row' }, h('span', {}, `${i + 1}`), select([['', '(none)'], ...detail.map(f => [f.name, f.name] as [string, string])], s.field, `Sort ${i + 1}`, v => { s.field = v; }), dir);
    }));
    const nums = detail.filter(numeric);
    if (!nums.length) { summaryBox.replaceChildren(h('div', {}, 'No numeric fields to summarize.')); return; }
    const fns: SummaryFn[] = ['sum', 'avg', 'min', 'max'];
    summaryBox.replaceChildren(
      h('table', {},
        h('tr', {}, h('th', {}, 'Field'), ...fns.map(fn => h('th', {}, fn[0].toUpperCase() + fn.slice(1)))),
        ...nums.map(f => h('tr', {}, h('td', {}, f.name), ...fns.map(fn => {
          const set = summary.get(f.name) ?? new Set<SummaryFn>();
          return h('td', {}, check(`rw-sum-${f.name}-${fn}`.replace(/[^\w-]/g, '_'), '', set.has(fn), v => {
            const s = summary.get(f.name) ?? new Set<SummaryFn>();
            if (v) s.add(fn); else s.delete(fn);
            summary.set(f.name, s);
          }));
        })))),
      h('div', { class: 'rw-options' },
        h('fieldset', {}, h('legend', {}, 'Show'),
          radio('show', 'detail', 'Detail and Summary', !summaryOnly, () => { summaryOnly = false; }),
          radio('show', 'summary', 'Summary Only', summaryOnly, () => { summaryOnly = true; })),
        check('rw-percent', 'Calculate percent of total for sums', percent, v => { percent = v; })));
  };
  const step3 = h('div', { class: 'rw' },
    h('div', {}, 'What sort order do you want for detail records? And which summary values?'), sortBox, h('div', {}, 'Summary Options:'), summaryBox);

  // -- step 4: layout --
  const layoutBox = h('div', { class: 'rw-col' });
  const renderLayout = () => {
    const kinds: [ReportLayoutKind, string][] = groups.length
      ? [['stepped', 'Stepped'], ['block', 'Block'], ['outline', 'Outline'], ['alignLeft', 'Align Left']]
      : [['tabular', 'Tabular'], ['columnar', 'Columnar']];
    if (!kinds.some(k => k[0] === layout)) layout = kinds[0][0];
    layoutBox.replaceChildren(...kinds.map(([k, t]) => radio('layout', k, t, layout === k, () => { layout = k; })));
  };
  const step4 = h('div', { class: 'rw' },
    h('div', {}, 'How would you like to lay out your report?'),
    h('div', { class: 'rw-options' },
      h('fieldset', {}, h('legend', {}, 'Layout'), layoutBox),
      h('fieldset', {}, h('legend', {}, 'Orientation'),
        radio('orient', 'portrait', 'Portrait', true, () => { orientation = 'portrait'; }),
        radio('orient', 'landscape', 'Landscape', false, () => { orientation = 'landscape'; }))),
    check('rw-fit', 'Adjust the field width so all fields fit on a page.', true, v => { fitWidth = v; }));

  // -- step 5: style --
  const step5 = h('div', { class: 'rw' },
    h('div', {}, 'What style would you like?'),
    h('fieldset', {}, h('legend', {}, 'Style'),
      ...(Object.keys(STYLES) as ReportStyle[]).map(k => radio('style', k, STYLES[k].caption, k === style, () => { style = k; }))));

  // -- step 6: title --
  const step6 = h('div', { class: 'rw' },
    h('div', {}, 'What title do you want for your report?'), title,
    h('div', {}, 'Do you want to preview the report or modify the report\'s design?'),
    radio('open', 'preview', 'Preview the report.', true, () => { open = 'preview'; }),
    radio('open', 'design', 'Modify the report\'s design.', false, () => { open = 'design'; }));

  const steps = [step1, step2, step3, step4, step5, step6];
  const content = h('div', {}, step1);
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
    if (step === 1) renderGroups();
    if (step === 2) renderSorts();
    if (step === 3) renderLayout();
    content.replaceChildren(steps[step]);
    sync();
  };
  await loadFields();
  queueMicrotask(sync);
  const r = await showDialog98(doc, {
    title: 'Report Wizard',
    content,
    buttons: [
      { label: 'Cancel', value: 'cancel', cancel: true },
      { label: '< Back', value: 'back', action: () => go(-1) },
      { label: 'Next >', value: 'next', action: () => go(1) },
      { label: 'Finish', value: 'finish', default: true },
    ],
  });
  if (r !== 'finish' || !chosen.length) return null;
  let lay = layout as ReportLayoutKind;
  if (!groups.length && lay !== 'columnar') lay = 'tabular';
  if (groups.length && (lay === 'tabular' || lay === 'columnar')) lay = 'stepped';
  const buildGroups: BuildGroup[] = groups.map(g => {
    const [on, n] = g.on.split(':');
    return { field: g.field, groupOn: on as GroupOn, ...(n ? { interval: Number(n) } : {}) };
  });
  return {
    open,
    options: {
      title: title.value.trim() || source,
      recordSource: source,
      fields: chosen.filter(f => !groups.some(g => g.field === f)),
      groups: buildGroups,
      sorts: sorts.filter(s => s.field).map(s => ({ field: s.field, descending: s.desc })),
      summary: [...summary].filter(([, s]) => s.size).map(([field, s]) => ({ field, fns: [...s] })),
      summaryOnly, percent, layout: lay, orientation, fitWidth, style,
    },
  };
}

/** AutoReport without a selected table or query: which one. Null when cancelled. */
export async function chooseReportSource(doc: Document, sources: QuerySource[], kind: 'columnar' | 'tabular'): Promise<string | null> {
  const t = `AutoReport: ${kind === 'columnar' ? 'Columnar' : 'Tabular'}`;
  if (!sources.length) {
    await messageBox98(doc, { prompt: 'The database has no tables or queries to base a report on.', title: t, buttons: 48 });
    return null;
  }
  const sel = select(sources.map(s => [s.name, label(s)]), sources[0].name, 'Table or query');
  const r = await showDialog98(doc, {
    title: t,
    content: h('div', { class: 'rw', style: { minHeight: '0', width: '300px' } },
      h('div', {}, 'Choose the table or query where the object\'s data comes from:'), sel),
    buttons: [{ label: 'OK', value: 'ok', default: true }, { label: 'Cancel', value: 'cancel', cancel: true }],
  });
  return r === 'ok' ? sel.value : null;
}
