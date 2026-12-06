// View > Sorting and Grouping: a grid of up to 10 levels (Field/Expression and Sort Order) with the selected level's
// Group Properties below it (Group Header, Group Footer, Group On, Group Interval, Keep Together). OK returns the rows
// (each with the index it had, so its sections move with it); clearing a row's field removes the level.

import { h } from '@vb/ui98/dom';
import { showDialog98 } from '@vb/ui98/dialogs';
import { defaultGroup, type GroupKeepTogether, type GroupLevel, type GroupOn, type GroupingRow } from '../reportModel';

const ROWS = 10;
const GROUP_ON: [GroupOn, string][] = [
  ['each', 'Each Value'], ['prefix', 'Prefix Characters'], ['year', 'Year'], ['qtr', 'Qtr'], ['month', 'Month'], ['week', 'Week'],
  ['day', 'Day'], ['hour', 'Hour'], ['minute', 'Minute'], ['interval', 'Interval'],
];
const KEEP: [GroupKeepTogether, string][] = [['no', 'No'], ['whole', 'Whole Group'], ['first', 'With First Detail']];

function select(items: [string, string][], value: string, cls: string): HTMLSelectElement {
  const s = h('select', { class: cls }, ...items.map(([v, l]) => h('option', { value: v }, l))) as HTMLSelectElement;
  s.value = value;
  return s;
}

/** The dialog; null when cancelled. `fields`: the record source's fields for the Field/Expression lists. */
export async function sortingAndGrouping(doc: Document, groups: readonly GroupLevel[], fields: readonly string[]): Promise<GroupingRow[] | null> {
  const rows: { group: GroupLevel; from?: number; field: HTMLInputElement; order: HTMLSelectElement; mark: HTMLElement }[] = [];
  const listId = `sg-fields-${Math.random().toString(36).slice(2)}`;
  const datalist = h('datalist', { id: listId }, ...fields.map(f => h('option', { value: f })));
  const grid = h('div', { class: 'sg-grid' },
    h('div', { class: 'sg-head' }, h('span', { class: 'sg-mark' }), h('span', {}, 'Field/Expression'), h('span', {}, 'Sort Order')));
  let current = 0;
  const header = select([['true', 'Yes'], ['false', 'No']], 'false', 'sg-header');
  const footer = select([['true', 'Yes'], ['false', 'No']], 'false', 'sg-footer');
  const groupOn = select(GROUP_ON, 'each', 'sg-groupon');
  const interval = h('input', { type: 'text', class: 'sg-interval', value: '1' }) as HTMLInputElement;
  const keep = select(KEEP, 'no', 'sg-keep');
  const props = h('div', { class: 'sg-props' },
    h('label', {}, 'Group Header'), header, h('label', {}, 'Group Footer'), footer, h('label', {}, 'Group On'), groupOn,
    h('label', {}, 'Group Interval'), interval, h('label', {}, 'Keep Together'), keep);

  const show = () => {
    rows.forEach((r, i) => r.mark.textContent = i === current ? '▶' : '');
    const r = rows[current];
    const on = !!r.field.value.trim();
    for (const el of [header, footer, groupOn, interval, keep]) el.disabled = !on;
    header.value = String(r.group.groupHeader);
    footer.value = String(r.group.groupFooter);
    groupOn.value = r.group.groupOn;
    interval.value = String(r.group.groupInterval);
    keep.value = r.group.keepTogether;
  };
  const edit = (fn: (g: GroupLevel) => void) => () => { fn(rows[current].group); };
  header.addEventListener('change', edit(g => { g.groupHeader = header.value === 'true'; }));
  footer.addEventListener('change', edit(g => { g.groupFooter = footer.value === 'true'; }));
  groupOn.addEventListener('change', edit(g => { g.groupOn = groupOn.value as GroupOn; }));
  interval.addEventListener('change', edit(g => { g.groupInterval = Math.max(1, Math.floor(Number(interval.value) || 1)); }));
  keep.addEventListener('change', edit(g => { g.keepTogether = keep.value as GroupKeepTogether; }));

  for (let i = 0; i < ROWS; i++) {
    const g = groups[i];
    const group = g ? { ...g } : { ...defaultGroup(), groupHeader: false };
    const field = h('input', { type: 'text', class: 'sg-field', list: listId, value: g?.controlSource ?? '' }) as HTMLInputElement;
    const order = select([['asc', 'Ascending'], ['desc', 'Descending']], g?.descending ? 'desc' : 'asc', 'sg-order');
    const mark = h('span', { class: 'sg-mark' });
    const row = { group, ...(g ? { from: i } : {}), field, order, mark };
    rows.push(row);
    const focus = () => { current = i; show(); };
    field.addEventListener('focus', focus);
    order.addEventListener('focus', focus);
    field.addEventListener('input', () => show());
    order.addEventListener('change', () => { group.descending = order.value === 'desc'; });
    grid.append(h('div', { class: 'sg-row', dataset: { row: String(i) } }, mark, field, order));
  }
  show();
  const content = h('div', { class: 'sg' }, datalist, grid, h('div', { class: 'sg-caption' }, 'Group Properties'), props);
  const r = await showDialog98(doc, {
    title: 'Sorting and Grouping', content,
    buttons: [{ label: 'OK', value: 'ok', default: true }, { label: 'Cancel', value: 'cancel', cancel: true }],
  });
  if (r !== 'ok') return null;
  return rows.filter(x => x.field.value.trim()).map(x => ({
    group: { ...x.group, controlSource: x.field.value.trim(), descending: x.order.value === 'desc' },
    ...(x.from !== undefined ? { from: x.from } : {}),
  }));
}
