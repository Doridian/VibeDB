// The Table Wizard: pick a sample table, move its fields over, name the table and choose a primary key. A Win98 wizard
// (Cancel / Back / Next / Finish) in one dialog whose pages are swapped.

import { createCombo } from '@vb/ui98/combo';
import { h } from '@vb/ui98/dom';
import { inputBox98, messageBox98, showDialog98 } from '@vb/ui98/dialogs';
import type { SchemaStore } from '../schema/schemaStore';
import { SAMPLE_TABLES, choiceProblems, tableFromChoice, type SampleField, type WizardChoice } from './sampleTables';
import { freshTableName } from './saveFlow';
import './tableDesign.css';

const TITLE = 'Table Wizard';
const lc = (s: string) => s.toLowerCase();

export type AfterWizard = 'design' | 'datasheet';
export interface TableWizardOptions {
  doc: Document;
  schema: SchemaStore;
  /** The table has been created. */
  onCreated(name: string, view: AfterWizard): void;
}

type Page = 'fields' | 'name' | 'key' | 'finish';

/** A list box: click selects, ctrl toggles, shift extends; double-click calls `activate`. */
class ListBox {
  readonly el = h('div', { class: 'tw-list', tabindex: '0' });
  private items: string[] = [];
  selected = new Set<number>();
  private anchor = 0;
  onActivate: (i: number) => void = () => {};
  onChange: () => void = () => {};

  setItems(items: string[], keep = false): void {
    this.items = items;
    if (!keep) this.selected = new Set();
    this.selected = new Set([...this.selected].filter(i => i < items.length));
    this.render();
  }

  get values(): number[] { return [...this.selected].sort((a, b) => a - b); }

  private render(): void {
    this.el.replaceChildren(...this.items.map((text, i) => {
      const row = h('div', { class: `tw-item${this.selected.has(i) ? ' selected' : ''}` }, text);
      row.addEventListener('mousedown', e => {
        this.el.focus();
        e.preventDefault();
        if (e.shiftKey) { this.selected = new Set(); for (let k = Math.min(this.anchor, i); k <= Math.max(this.anchor, i); k++) this.selected.add(k); }
        else if (e.ctrlKey || e.metaKey) { if (this.selected.has(i)) this.selected.delete(i); else this.selected.add(i); this.anchor = i; }
        else { this.selected = new Set([i]); this.anchor = i; }
        this.render();
        this.onChange();
      });
      row.addEventListener('dblclick', () => this.onActivate(i));
      return row;
    }));
  }
}

export async function openTableWizard(o: TableWizardOptions): Promise<void> {
  const choice: WizardChoice = { tableName: '', fields: [], key: 'auto' };
  let sample = SAMPLE_TABLES[0];
  let keyIsOwn = false;
  const used = new Set<string>();   // sample fields already moved over (by name)
  const suggestedName = await freshTableName(o.schema);
  let page: Page = 'fields';
  let after: AfterWizard = 'design';

  // -- page 1 ---------------------------------------------------------------------------------------------------------
  const tables = new ListBox();
  const avail = new ListBox();
  const mine = new ListBox();
  const availFields = () => sample.fields.filter(f => !used.has(lc(f.name)));
  const refresh = () => {
    avail.setItems(availFields().map(f => f.name));
    mine.setItems(choice.fields.map(f => f.name));
    sync();
  };
  const move = (names: SampleField[]) => {
    for (const f of names) { choice.fields.push({ ...f }); used.add(lc(f.name)); }
    refresh();
  };
  const back = (idx: number[]) => {
    const gone = idx.map(i => choice.fields[i]).filter(Boolean);
    choice.fields = choice.fields.filter(f => !gone.includes(f));
    for (const f of gone) used.delete(lc(f.name));
    refresh();
  };
  tables.setItems(SAMPLE_TABLES.map(s => s.name));
  tables.selected = new Set([0]);
  tables.setItems(SAMPLE_TABLES.map(s => s.name), true);
  tables.onChange = () => {
    const i = tables.values[0];
    if (i === undefined || SAMPLE_TABLES[i] === sample) return;
    sample = SAMPLE_TABLES[i];
    avail.setItems(availFields().map(f => f.name));
  };
  avail.onActivate = i => move([availFields()[i]]);
  mine.onActivate = i => back([i]);
  const mv = (label: string, title: string, run: () => void) => {
    const b = h('button', { type: 'button', class: 'tw-move', title }, label) as HTMLButtonElement;
    b.addEventListener('click', run);
    return b;
  };
  const rename = h('button', { type: 'button', class: 'tw-rename' }, 'Rename Field...') as HTMLButtonElement;
  rename.addEventListener('click', async () => {
    const i = mine.values[0];
    if (i === undefined) return;
    const text = (await inputBox98(o.doc, { prompt: 'Rename field:', title: TITLE, defaultText: choice.fields[i].name })).trim();
    if (!text) return;
    if (choice.fields.some((f, k) => k !== i && lc(f.name) === lc(text))) { await messageBox98(o.doc, { prompt: `The field name '${text}' is already used.`, title: TITLE, buttons: 48 }); return; }
    choice.fields[i].name = text;
    mine.setItems(choice.fields.map(f => f.name), true);
  });
  const page1 = h('div', { class: 'tw-page' },
    h('div', { class: 'tw-text' }, 'Which of the sample tables listed below do you want to use to create your table? Pick a sample field, then click the arrow to move it to your new table.'),
    h('div', { class: 'tw-cols' },
      h('div', { class: 'tw-col' }, h('div', {}, 'Sample Tables:'), tables.el),
      h('div', { class: 'tw-col' }, h('div', {}, 'Sample Fields:'), avail.el),
      h('div', { class: 'tw-col tw-movers' },
        mv('>', 'Add the selected fields', () => move(avail.values.map(i => availFields()[i]))),
        mv('>>', 'Add all fields', () => move(availFields())),
        mv('<', 'Remove the selected fields', () => back(mine.values)),
        mv('<<', 'Remove all fields', () => back(choice.fields.map((_, i) => i)))),
      h('div', { class: 'tw-col' }, h('div', {}, 'Fields in my new table:'), mine.el)),
    h('div', { class: 'tw-foot' }, rename));

  // -- page 2 ---------------------------------------------------------------------------------------------------------
  const nameInput = h('input', { type: 'text', class: 'tw-name', value: suggestedName, 'data-autofocus': '' }) as HTMLInputElement;
  choice.tableName = suggestedName;
  nameInput.addEventListener('input', () => { choice.tableName = nameInput.value; });
  const radio = (group: string, label: string, checked: boolean, on: () => void) => {
    const input = h('input', { type: 'radio', name: group }) as HTMLInputElement;
    input.checked = checked;
    input.addEventListener('change', () => { if (input.checked) on(); });
    return h('label', { class: 'tw-radio' }, input, label);
  };
  const page2 = h('div', { class: 'tw-page' },
    h('div', { class: 'tw-text' }, 'What do you want to name your new table?'), nameInput,
    h('div', { class: 'tw-text' }, 'VibeDB can set a primary key for you, or you can set it yourself. A primary key is a field that is different in every record.'),
    h('div', { class: 'tw-text' }, 'Do you want VibeDB to set a primary key for you?'),
    radio('pk', 'Yes, set a primary key for me.', true, () => { keyIsOwn = false; choice.key = 'auto'; }),
    radio('pk', "No, I'll set the primary key.", false, () => { keyIsOwn = true; choice.key = 'field'; }));

  // -- page 3 ---------------------------------------------------------------------------------------------------------
  const keyHolder = h('div', { class: 'tw-keybox' });
  const buildKeyPage = () => {
    const names = ['(No primary key)', ...choice.fields.map(f => f.name)];
    const cur = choice.keyField && choice.fields.some(f => f.name === choice.keyField) ? choice.keyField : (choice.fields.find(f => f.type === 'autonumber')?.name ?? names[1]);
    choice.keyField = cur;
    const combo = createCombo({ items: names, value: choice.key === 'none' ? names[0] : cur!, onChange: v => {
      if (v === names[0]) choice.key = 'none'; else { choice.key = 'field'; choice.keyField = v; }
    } });
    keyHolder.replaceChildren(combo.el);
    if (choice.key === 'none') choice.keyField = undefined; else choice.key = 'field';
  };
  const page3 = h('div', { class: 'tw-page' },
    h('div', { class: 'tw-text' }, 'Which field will have data that is unique for each record?'), keyHolder);

  // -- page 4 ---------------------------------------------------------------------------------------------------------
  const page4 = h('div', { class: 'tw-page' },
    h('div', { class: 'tw-text' }, 'That is all the information the wizard needs to create your table.'),
    h('div', { class: 'tw-text' }, 'What do you want to do next?'),
    radio('after', "Modify the table design.", true, () => { after = 'design'; }),
    radio('after', 'Enter data directly into the table.', false, () => { after = 'datasheet'; }));

  // -- the frame ------------------------------------------------------------------------------------------------------
  const pages: Record<Page, HTMLElement> = { fields: page1, name: page2, key: page3, finish: page4 };
  const content = h('div', { class: 'tw' }, page1);
  let backBtn: HTMLButtonElement, nextBtn: HTMLButtonElement, finishBtn: HTMLButtonElement;
  const order = (): Page[] => (keyIsOwn ? ['fields', 'name', 'key', 'finish'] : ['fields', 'name', 'finish']);
  function sync(): void {
    if (!backBtn) return;
    const i = order().indexOf(page);
    backBtn.disabled = i <= 0;
    nextBtn.disabled = i >= order().length - 1 || (page === 'fields' && !choice.fields.length);
    finishBtn.disabled = !choice.fields.length;
  }
  const show = (p: Page) => {
    page = p;
    if (p === 'key') buildKeyPage();
    content.replaceChildren(pages[p]);
    sync();
  };
  const step = async (dir: 1 | -1) => {
    const ord = order();
    const next = ord[ord.indexOf(page) + dir];
    if (!next) return;
    if (page === 'name' && dir === 1) {
      const name = choice.tableName.trim();
      const taken = !!name && await o.schema.nameTaken(name);
      const probs = choiceProblems({ ...choice, tableName: name }, taken);
      if (probs.length) { await messageBox98(o.doc, { prompt: probs.join('\n'), title: TITLE, buttons: 48 }); return; }
    }
    show(next);
  };
  refresh();

  for (;;) {
    const shown = showDialog98(o.doc, {
      title: TITLE, content, placeKey: 'td-wizard',
      buttons: [
        { label: 'Cancel', value: 'cancel', cancel: true },
        { label: '< Back', value: 'back', action: () => void step(-1) },
        { label: 'Next >', value: 'next', default: true, action: () => void step(1) },
        { label: 'Finish', value: 'finish' },
      ],
    });
    // the dialog is in the document already: find its buttons to enable and disable them
    const overlays = o.doc.querySelectorAll('.dlg98-overlay');
    const btns = overlays[overlays.length - 1].querySelectorAll<HTMLButtonElement>('.dlg98-buttons button');
    [, backBtn, nextBtn, finishBtn] = [...btns];
    sync();
    const v = await shown;
    if (v !== 'finish') return;
    const name = choice.tableName.trim();
    const probs = choiceProblems({ ...choice, tableName: name }, !!name && await o.schema.nameTaken(name));
    if (!probs.length) {
      try {
        const def = tableFromChoice({ ...choice, tableName: name });
        await o.schema.create(def);
        o.onCreated(name, after);
      } catch (e) {
        await messageBox98(o.doc, { prompt: (e as Error).message.replace(/^\d+\|/, ''), title: TITLE, buttons: 16 });
      }
      return;
    }
    await messageBox98(o.doc, { prompt: probs.join('\n'), title: TITLE, buttons: 48 });
    show(choice.fields.length ? 'name' : 'fields');
  }
}
