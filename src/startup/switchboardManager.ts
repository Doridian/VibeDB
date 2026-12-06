// Tools > Database Utilities > Switchboard Manager: edit the pages and items, then OK writes the table "Switchboard Items"
// and generates the form "Switchboard" (and its VBA) again.

import { createCombo } from '@vb/ui98/combo';
import { inputBox98, messageBox98, showDialog98 } from '@vb/ui98/dialogs';
import { h } from '@vb/ui98/dom';
import { textInput } from '../importExport/dialogKit';
import type { VdbFile } from '../db/vdbFile';
import {
  COMMANDS, Cmd, MAX_ITEMS, SWITCHBOARD_FORM, loadSwitchboard, needsArgument, writeSwitchboard,
  type CmdId, type SwItem, type SwModel, type SwPage,
} from './switchboard';
import './startup.css';

export interface ManagerEnv {
  vdb: VdbFile;
  /** DoCmd.OpenReport works (otherwise the Open Report command is left out). */
  reports: boolean;
  forms(): Promise<string[]>;
  reportNames(): Promise<string[]>;
  /** The current Display Form of the startup options. */
  startupForm(): Promise<string>;
  setStartupForm(name: string): Promise<void>;
}

/** A list of rows with one selected; a double click opens it. */
class Rows {
  readonly el = h('div', { class: 'sw-pages', tabindex: '0' });
  selected = -1;
  onDouble: () => void = () => {};
  onSelect: () => void = () => {};
  private rows: { label: string; off?: boolean }[] = [];
  select(i: number): void { this.set(this.rows, i); this.onSelect(); }
  set(rows: { label: string; off?: boolean }[], selected = this.selected): void {
    this.rows = rows;
    this.selected = Math.min(selected, rows.length - 1);
    this.el.replaceChildren(...rows.map((r, i) => {
      const el = h('div', { class: `sw-row${i === this.selected ? ' on' : ''}${r.off ? ' off' : ''}`, 'data-index': String(i) }, r.label || ' ');
      el.addEventListener('click', () => { this.selected = i; this.set(this.rows, i); this.onSelect(); });
      el.addEventListener('dblclick', () => this.onDouble());
      return el;
    }));
  }
}

const button = (label: string, run: () => void): HTMLButtonElement => {
  const b = h('button', { type: 'button' }, label) as HTMLButtonElement;
  b.addEventListener('click', run);
  return b;
};

/** Resolves true when the switchboard was written. */
export async function switchboardManager(doc: Document, env: ManagerEnv): Promise<boolean> {
  const model = await loadSwitchboard(env.vdb);
  const tableExisted = (await env.vdb.tables()).some(t => t.toLowerCase() === 'switchboard items');
  const pages = new Rows();
  const render = () => pages.set(model.pages.map((p, i) => ({ label: i === 0 ? `${p.name} (Default)` : p.name })));
  const sel = () => model.pages[pages.selected];
  const edit = async () => { const p = sel(); if (p) { await editPage(doc, model, p, env); render(); } };
  pages.onDouble = () => void edit();
  render();
  pages.select(0);
  const side = h('div', { class: 'sw-side' },
    button('New...', () => void (async () => {
      const name = (await inputBox98(doc, { prompt: 'Switchboard Page Name:', title: 'New', defaultText: '' })).trim();
      if (!name) return;
      if (model.pages.some(p => p.name.toLowerCase() === name.toLowerCase())) {
        await messageBox98(doc, { prompt: `There is a switchboard page named '${name}' already.`, title: 'Switchboard Manager', buttons: 48 });
        return;
      }
      model.pages.push({ id: Math.max(...model.pages.map(p => p.id)) + 1, name, items: [] });
      render();
      pages.select(model.pages.length - 1);
    })()),
    button('Edit...', () => void edit()),
    button('Delete', () => void (async () => {
      const p = sel();
      if (!p) return;
      if (model.pages.length === 1 || pages.selected === 0) {
        await messageBox98(doc, { prompt: 'You can\'t delete the default switchboard page. Make another page the default first.', title: 'Switchboard Manager', buttons: 48 });
        return;
      }
      const r = await messageBox98(doc, { prompt: `Delete the switchboard page '${p.name}' and the items that go to it?`, title: 'Switchboard Manager', buttons: 4 + 32 });
      if (r !== 6) return;
      model.pages.splice(pages.selected, 1);
      for (const q of model.pages) q.items = q.items.filter(it => !(it.command === Cmd.GoTo && it.argument === String(p.id)));
      render();
    })()),
    button('Make Default', () => {
      const i = pages.selected;
      if (i > 0) { const [p] = model.pages.splice(i, 1); model.pages.unshift(p); render(); pages.select(0); }
    }));
  const content = h('div', { class: 'ie', style: 'height:300px;width:440px' },
    h('div', { class: 'ie-text' }, 'Switchboard Pages:'),
    h('div', { class: 'sw-cols' }, pages.el, side),
    h('div', { class: 'ie-note' }, 'OK writes the table "Switchboard Items" and the form "Switchboard".'));
  const v = await showDialog98(doc, {
    title: 'Switchboard Manager', content, placeKey: 'sw-manager',
    buttons: [{ label: 'OK', value: 'ok', default: true }, { label: 'Cancel', value: 'cancel', cancel: true }],
  });
  if (v !== 'ok') return false;
  const formExists = !!(await env.vdb.getObject('form', SWITCHBOARD_FORM));
  if (formExists && !tableExisted) {
    const r = await messageBox98(doc, { prompt: `A form named '${SWITCHBOARD_FORM}' already exists and was not made by the Switchboard Manager. Replace it?`, title: 'Switchboard Manager', buttons: 4 + 32 });
    if (r !== 6) return false;
  }
  await writeSwitchboard(env.vdb, model, { reports: env.reports });
  if ((await env.startupForm()) !== SWITCHBOARD_FORM) {
    const r = await messageBox98(doc, { prompt: 'The Switchboard form was written. Open it when this database starts?', title: 'Switchboard Manager', buttons: 4 + 32 });
    if (r === 6) await env.setStartupForm(SWITCHBOARD_FORM);
  }
  return true;
}

/** The items of one page. */
async function editPage(doc: Document, model: SwModel, page: SwPage, env: ManagerEnv): Promise<void> {
  const name = textInput(page.name, v => { page.name = v; }, { width: '280px', testid: 'sw-page-name' });
  const items = new Rows();
  const labelOf = (it: SwItem) => `${it.text}   [${COMMANDS.find(c => c.id === it.command)?.label ?? ''}]`;
  const render = (sel?: number) => { items.set(page.items.map(i => ({ label: labelOf(i) })), sel ?? items.selected); sync(); };
  const mk = (label: string, run: () => void) => button(label, run);
  const nw = mk('New...', () => void (async () => {
    if (page.items.length >= MAX_ITEMS) return;
    const it = await editItem(doc, null, model, env);
    if (it) { page.items.push(it); render(page.items.length - 1); }
  })());
  const ed = mk('Edit...', () => void (async () => {
    const cur = page.items[items.selected];
    if (!cur) return;
    const it = await editItem(doc, cur, model, env);
    if (it) { page.items[items.selected] = it; render(); }
  })());
  const del = mk('Delete', () => { if (items.selected >= 0) { page.items.splice(items.selected, 1); render(); } });
  const move = (d: number) => () => {
    const i = items.selected, j = i + d;
    if (i < 0 || j < 0 || j >= page.items.length) return;
    [page.items[i], page.items[j]] = [page.items[j], page.items[i]];
    render(j);
  };
  const up = mk('Move Up', move(-1)), down = mk('Move Down', move(1));
  function sync() {
    nw.disabled = page.items.length >= MAX_ITEMS;
    const any = items.selected >= 0;
    for (const b of [ed, del, up, down]) b.disabled = !any;
  }
  items.onSelect = sync;
  items.onDouble = () => ed.click();
  render(0);
  const content = h('div', { class: 'ie sw-edit', style: 'height:320px;width:520px' },
    h('div', { class: 'ie-row' }, h('span', { class: 'ie-label' }, 'Switchboard Name:'), name),
    h('div', { class: 'ie-text' }, `Items on this switchboard page (at most ${MAX_ITEMS}):`),
    h('div', { class: 'sw-cols' }, items.el, h('div', { class: 'sw-side' }, nw, ed, del, up, down)));
  await showDialog98(doc, {
    title: 'Edit Switchboard Page', content, placeKey: 'sw-page',
    buttons: [{ label: 'Close', value: 'close', default: true, cancel: true }],
  });
  page.name = page.name.trim() || `Page ${page.id}`;
}

/** One item; null when cancelled. */
async function editItem(doc: Document, item: SwItem | null, model: SwModel, env: ManagerEnv): Promise<SwItem | null> {
  const cur: SwItem = item ? { ...item } : { text: '', command: Cmd.GoTo, argument: '' };
  const [forms, reports] = await Promise.all([env.forms(), env.reportNames()]);
  const commands = COMMANDS.filter(c => env.reports || c.id !== Cmd.OpenReport || cur.command === Cmd.OpenReport);
  const text = textInput(cur.text, v => { cur.text = v; sync(); }, { width: '300px', testid: 'sw-item-text' });
  text.dataset.autofocus = '1';
  const argHost = h('div', { class: 'ie-row' });
  const note = h('div', { class: 'ie-note' }, env.reports ? '' : 'Open Report is not available in this version.');
  const command = createCombo({
    items: commands.map(c => c.label), value: commands.find(c => c.id === cur.command)?.label ?? commands[0].label,
    onChange: v => {
      cur.command = commands.find(c => c.label === v)!.id;
      cur.argument = defaultArgument(cur.command);
      renderArg();
      sync();
    },
  });
  command.el.classList.add('wide');
  command.el.dataset.testid = 'sw-item-command';
  const pageNames = () => model.pages.map(p => p.name);
  function defaultArgument(c: CmdId): string {
    if (c === Cmd.GoTo) return String(model.pages[0].id);
    if (c === Cmd.AddForm || c === Cmd.EditForm) return forms[0] ?? '';
    if (c === Cmd.OpenReport) return reports[0] ?? '';
    return '';
  }
  function renderArg(): void {
    const c = cur.command;
    argHost.replaceChildren();
    if (!needsArgument(c)) return;
    const label = c === Cmd.GoTo ? 'Switchboard:' : c === Cmd.OpenReport ? 'Report:' : c === Cmd.RunCode ? 'Function Name:' : 'Form:';
    argHost.append(h('span', { class: 'ie-label' }, label));
    if (c === Cmd.RunCode) {
      argHost.append(textInput(cur.argument, v => { cur.argument = v.trim(); sync(); }, { width: '260px', testid: 'sw-item-arg' }));
      return;
    }
    const names = c === Cmd.GoTo ? pageNames() : c === Cmd.OpenReport ? reports : forms;
    const shown = c === Cmd.GoTo ? model.pages.find(p => String(p.id) === cur.argument)?.name ?? '' : cur.argument;
    const combo = createCombo({
      items: names, value: shown,
      onChange: v => { cur.argument = c === Cmd.GoTo ? String(model.pages.find(p => p.name === v)?.id ?? '') : v; sync(); },
    });
    combo.el.classList.add('wide');
    combo.el.dataset.testid = 'sw-item-arg';
    argHost.append(combo.el);
  }
  renderArg();
  const valid = () => cur.text.trim() !== '' && (!needsArgument(cur.command) || cur.argument.trim() !== '');
  let ok: HTMLButtonElement | undefined;
  function sync() { if (ok) ok.disabled = !valid(); }
  const content = h('div', { class: 'ie sw-edit', style: 'height:auto;width:480px' },
    h('div', { class: 'ie-row' }, h('span', { class: 'ie-label' }, 'Text:'), text),
    h('div', { class: 'ie-row' }, h('span', { class: 'ie-label' }, 'Command:'), command.el),
    argHost, note);
  const shown = showDialog98(doc, {
    title: item ? 'Edit Switchboard Item' : 'New Switchboard Item', content, placeKey: 'sw-item',
    buttons: [{ label: 'OK', value: 'ok', default: true }, { label: 'Cancel', value: 'cancel', cancel: true }],
  });
  const overlays = doc.querySelectorAll('.dlg98-overlay');
  ok = overlays[overlays.length - 1].querySelector<HTMLButtonElement>('.dlg98-buttons button') ?? undefined;
  sync();
  const v = await shown;
  return v === 'ok' ? { ...cur, text: cur.text.trim() } : null;
}
