// Small widgets the import and export dialogs share: radio buttons, check boxes, a preview grid and a list with check marks.

import { h } from '@vb/ui98/dom';
import './importExport.css';

// 98.css draws a check box or radio button on the label that follows the input (`for` its id), so they come as a pair.
let nextId = 0;

export function radio(group: string, label: string, checked: boolean, on: () => void): { el: HTMLElement; input: HTMLInputElement } {
  const id = `ie-r${++nextId}`;
  const input = h('input', { type: 'radio', name: group, id }) as HTMLInputElement;
  input.checked = checked;
  input.addEventListener('change', () => { if (input.checked) on(); });
  return { el: h('span', { class: 'ie-radio' }, input, h('label', { for: id }, label)), input };
}

export function checkbox(label: string, checked: boolean, on: (v: boolean) => void): { el: HTMLElement; input: HTMLInputElement } {
  const id = `ie-c${++nextId}`;
  const input = h('input', { type: 'checkbox', id }) as HTMLInputElement;
  input.checked = checked;
  input.addEventListener('change', () => on(input.checked));
  return { el: h('span', { class: 'ie-radio' }, input, h('label', { for: id }, label)), input };
}

export function textInput(value: string, on: (v: string) => void, o: { width?: string; testid?: string; maxLength?: number } = {}): HTMLInputElement {
  const input = h('input', { type: 'text', class: 'ie-input', value, 'data-testid': o.testid, maxlength: o.maxLength, style: o.width ? `width:${o.width}` : '' }) as HTMLInputElement;
  input.addEventListener('input', () => on(input.value));
  return input;
}

/** A grid of text: `headers` over `rows`, the column `selected` highlighted; clicking a header calls `onSelect`. */
export function previewGrid(headers: string[], rows: string[][], o: { selected?: number; onSelect?: (i: number) => void; boldHeader?: boolean } = {}): HTMLElement {
  const head = h('tr', {}, ...headers.map((t, i) => {
    const th = h('th', { class: `${o.selected === i ? 'sel' : ''}${o.boldHeader ? ' bold' : ''}`, title: t }, t);
    if (o.onSelect) th.addEventListener('click', () => o.onSelect!(i));
    return th;
  }));
  const body = rows.map(r => h('tr', {}, ...headers.map((_, i) => {
    const td = h('td', { class: o.selected === i ? 'sel' : '', title: r[i] ?? '' }, r[i] ?? '');
    if (o.onSelect) td.addEventListener('click', () => o.onSelect!(i));
    return td;
  })));
  return h('div', { class: 'ie-preview' }, h('table', {}, h('thead', {}, head), h('tbody', {}, ...body)));
}

/** A list box of check-marked rows (multi-select with a click on the box, or the row). */
export class CheckList {
  readonly el = h('div', { class: 'ie-list', tabindex: '0', 'data-testid': 'ie-list' });
  private items: { key: string; label: string; detail?: string; group?: string }[] = [];
  private checked = new Set<string>();
  onChange: () => void = () => {};

  setItems(items: { key: string; label: string; detail?: string; group?: string }[]): void {
    this.items = items;
    this.checked = new Set([...this.checked].filter(k => items.some(i => i.key === k)));
    this.render();
  }

  get selected(): string[] { return this.items.filter(i => this.checked.has(i.key)).map(i => i.key); }

  setAll(on: boolean): void {
    this.checked = on ? new Set(this.items.map(i => i.key)) : new Set();
    this.render();
    this.onChange();
  }

  private render(): void {
    const out: HTMLElement[] = [];
    let group: string | undefined;
    for (const it of this.items) {
      if (it.group !== undefined && it.group !== group) { group = it.group; out.push(h('div', { class: 'ie-group' }, it.group)); }
      const id = `ie-l${++nextId}`;
      const box = h('input', { type: 'checkbox', tabindex: '-1', 'data-key': it.key, id }) as HTMLInputElement;
      box.checked = this.checked.has(it.key);
      const row = h('div', { class: `ie-item${box.checked ? ' on' : ''}` }, box, h('label', { for: id, class: 'ie-name' }, it.label), ...(it.detail ? [h('span', { class: 'ie-detail' }, it.detail)] : []));
      box.addEventListener('change', () => {
        if (box.checked) this.checked.add(it.key); else this.checked.delete(it.key);
        row.classList.toggle('on', box.checked);
        this.onChange();
      });
      out.push(row);
    }
    this.el.replaceChildren(...out);
  }
}

/** The buttons of the dialog now on top (in order), for wizards that enable and disable them. */
export function topDialogButtons(doc: Document): HTMLButtonElement[] {
  const overlays = doc.querySelectorAll('.dlg98-overlay');
  return [...overlays[overlays.length - 1].querySelectorAll<HTMLButtonElement>('.dlg98-buttons button')];
}
