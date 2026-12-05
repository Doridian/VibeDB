// The Tab Order dialog (View > Tab Order) and Page Order (Tab Control menu): a list of rows dragged into the order the
// user wants, per section for Tab Order, with Auto Order (top to bottom, left to right).

import { h } from '@vb/ui98/dom';
import { showDialog98 } from '@vb/ui98/dialogs';

export interface OrderItem { id: string; label: string }

export interface OrderDialogOptions {
  title: string;
  /** Left list ("Section:"); omit for a single list. */
  sections?: { id: string; label: string }[];
  /** Heading of the right list. */
  listLabel?: string;
  items(section: string): OrderItem[];
  /** Auto Order button: the section's ids in automatic order. */
  auto?(section: string): string[];
  /** The section that is selected first. */
  first?: string;
}

/** Moves the entry at `from` so that it ends up at `to`. */
export function moveEntry<T>(list: readonly T[], from: number, to: number): T[] {
  const out = [...list];
  const [x] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(out.length, to)), 0, x);
  return out;
}

/** Resolves with the chosen order of every section that was shown (id → ids), or null when cancelled. */
export async function orderDialog(doc: Document, o: OrderDialogOptions): Promise<Record<string, string[]> | null> {
  const sections = o.sections ?? [{ id: '', label: '' }];
  let cur = o.first ?? sections[0].id;
  const orders = new Map<string, OrderItem[]>();
  const itemsOf = (s: string) => { if (!orders.has(s)) orders.set(s, o.items(s)); return orders.get(s)!; };
  let selected: string | null = null;

  const listEl = h('div', { class: 'od98-list', role: 'listbox', tabindex: '0' });
  const sectionEl = h('div', { class: 'od98-list od98-sections', role: 'listbox' });

  const renderList = () => {
    listEl.replaceChildren(...itemsOf(cur).map((it, i) => {
      const row = h('div', { class: `od98-row${it.id === selected ? ' selected' : ''}`, role: 'option', dataset: { id: it.id, i: String(i) } }, it.label);
      row.addEventListener('mousedown', e => {
        if (e.button !== 0) return;
        e.preventDefault();
        selected = it.id;
        const onMove = (ev: MouseEvent) => {
          const over = (ev.target as Element | null)?.closest<HTMLElement>('.od98-row');
          if (!over) return;
          const to = Number(over.dataset.i);
          const from = itemsOf(cur).findIndex(x => x.id === it.id);
          if (to !== from) { orders.set(cur, moveEntry(itemsOf(cur), from, to)); renderList(); }
        };
        const onUp = () => { doc.removeEventListener('mousemove', onMove, true); doc.removeEventListener('mouseup', onUp, true); };
        doc.addEventListener('mousemove', onMove, true);
        doc.addEventListener('mouseup', onUp, true);
        renderList();
      });
      return row;
    }));
  };
  const renderSections = () => {
    sectionEl.replaceChildren(...sections.map(s => {
      const row = h('div', { class: `od98-row${s.id === cur ? ' selected' : ''}`, role: 'option', dataset: { section: s.id } }, s.label);
      row.addEventListener('mousedown', () => { cur = s.id; selected = null; renderSections(); renderList(); });
      return row;
    }));
  };
  renderList();
  renderSections();

  const cols = [
    ...(o.sections ? [h('div', { class: 'od98-col' }, h('div', {}, 'Section:'), sectionEl)] : []),
    h('div', { class: 'od98-col od98-wide' }, h('div', {}, o.listLabel ?? 'Custom Order:'), listEl),
  ];
  const content = h('div', { class: 'od98' }, ...cols,
    h('div', { class: 'od98-hint' }, 'Click to select a row, or click and drag to select multiple... drag the selected row to move it.'));
  const buttons = [
    { label: 'OK', value: 'ok', default: true }, { label: 'Cancel', value: 'cancel', cancel: true },
    ...(o.auto ? [{ label: 'Auto Order', value: 'auto', action: () => {
      const ids = o.auto!(cur);
      const byId = new Map(itemsOf(cur).map(i => [i.id, i]));
      orders.set(cur, [...ids.map(id => byId.get(id)).filter((x): x is OrderItem => !!x), ...itemsOf(cur).filter(i => !ids.includes(i.id))]);
      renderList();
    } }] : []),
  ];
  const r = await showDialog98(doc, { title: o.title, content, buttons, buttonsSide: true });
  if (r !== 'ok') return null;
  return Object.fromEntries([...orders].map(([s, items]) => [s, items.map(i => i.id)]));
}
