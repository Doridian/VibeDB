// The lower pane of the Table Design view: tabs General and Lookup with the properties of the current field. What is
// shown comes from fieldProps.ts; this file only draws it and reports edits.

import { createCombo } from '@vb/ui98/combo';
import { h } from '@vb/ui98/dom';
import { createTabs } from '@vb/ui98/tabs';
import type { DesignModel } from './designModel';
import { NO_LOOKUP_TEXT, generalProps, lookupProps, type PropSpec } from './fieldProps';

export interface SheetContext {
  model: DesignModel;
  /** Names offered as a Row Source. */
  tables: string[];
  setHint(text: string): void;
  /** A property was changed in the model. */
  onEdit(): void;
  /** A typed value was refused. */
  refuse(message: string): Promise<void>;
}

interface Editor { spec: PropSpec; set(value: string): void; focus(): void }

/** What changes the set of editors (not their values): ids, and whether each is a list. */
const signature = (specs: PropSpec[]) => specs.map(s => `${s.id}${s.items ? '*' : ''}`).join(',');

export class PropertySheet {
  readonly el: HTMLElement;
  private readonly panels = [h('div', { class: 'td-props' }), h('div', { class: 'td-props' })];
  private readonly tabs;
  private index = -1;
  private editors = new Map<string, Editor>();
  private sigs = ['', ''];

  constructor(private readonly ctx: SheetContext) {
    this.tabs = createTabs([{ label: 'General', content: this.panels[0] }, { label: 'Lookup', content: this.panels[1] }]);
    this.el = this.tabs.el;
  }

  /** Shows the properties of the field at `index` (-1: none). */
  show(index: number): void {
    this.index = index;
    this.refresh(true);
  }

  /** Re-reads the current field; the editors are rebuilt only when the set of properties changed. */
  refresh(force = false): void {
    const f = this.ctx.model.fields[this.index];
    const lists = f ? [generalProps(f), lookupProps(f, this.ctx.tables)] : [[], []];
    const active = (this.el.ownerDocument.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-prop]')?.dataset.prop;
    lists.forEach((specs, t) => {
      const sig = signature(specs);
      if (force || sig !== this.sigs[t]) this.build(t, specs, !!f);
      this.sigs[t] = sig;
      for (const s of specs) {
        const ed = this.editors.get(`${t}:${s.id}`)!;
        ed.spec = s;
        ed.set(s.read(this.ctx.model, this.index));
      }
    });
    if (active) [...this.editors.values()].find(e => e.spec.id === active)?.focus();
  }

  private build(tab: number, specs: PropSpec[], hasField: boolean): void {
    for (const k of [...this.editors.keys()]) if (k.startsWith(`${tab}:`)) this.editors.delete(k);
    const rows = specs.map(s => this.row(tab, s));
    const empty = !hasField ? [] : specs.length ? [] : [h('div', { class: 'td-props-empty' }, NO_LOOKUP_TEXT)];
    this.panels[tab].replaceChildren(...rows, ...empty);
  }

  private row(tab: number, first: PropSpec): HTMLElement {
    const key = `${tab}:${first.id}`;
    const commit = async (text: string) => {
      const ed = this.editors.get(key)!;
      const problem = ed.spec.write(this.ctx.model, this.index, text);
      if (problem) {
        ed.set(ed.spec.read(this.ctx.model, this.index));
        await this.ctx.refuse(problem);
        return;
      }
      this.ctx.onEdit();
    };
    let editor: Editor;
    let control: HTMLElement;
    if (first.items) {
      const combo = createCombo({ items: first.items, editable: first.editable, onChange: v => void commit(v) });
      combo.el.classList.add('td-prop-combo');
      control = combo.el;
      editor = { spec: first, set: v => combo.setValue(v), focus: () => combo.el.querySelector('input')?.focus() };
    } else {
      const input = h('input', { type: 'text', class: 'td-prop-input' });
      input.addEventListener('change', () => void commit(input.value));
      // a value that would be refused turns red while it is typed, and the message comes when the box is left
      const judge = () => {
        const ed = this.editors.get(key);
        const problem = ed?.spec.check?.(input.value, this.ctx.model, this.index) ?? null;
        input.classList.toggle('td-invalid', !!problem);
        input.title = problem ?? '';
      };
      input.addEventListener('input', judge);
      control = input;
      editor = { spec: first, set: v => { if (input.value !== v) input.value = v; judge(); }, focus: () => input.focus() };
    }
    this.editors.set(key, editor);
    const row = h('div', { class: 'td-prop', dataset: { prop: first.id } }, h('label', { class: 'td-prop-label' }, first.label), control);
    row.addEventListener('focusin', () => this.ctx.setHint(this.editors.get(key)?.spec.hint ?? ''));
    return row;
  }
}
