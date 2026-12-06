// Tools > Startup...: the dialog for the database's startup options.

import { createCombo } from '@vb/ui98/combo';
import { showDialog98 } from '@vb/ui98/dialogs';
import { h } from '@vb/ui98/dom';
import { checkbox, textInput } from '../importExport/dialogKit';
import type { StartupOptions } from './startupOptions';
import './startup.css';

const NONE = '(none)';

/** Resolves with the edited options, or null when cancelled. */
export async function askStartup(doc: Document, current: StartupOptions, forms: string[]): Promise<StartupOptions | null> {
  const o = { ...current };
  const title = textInput(o.appTitle, v => { o.appTitle = v; }, { width: '260px', testid: 'su-title' });
  const form = createCombo({ items: [NONE, ...forms], value: o.displayForm || NONE, onChange: v => { o.displayForm = v === NONE ? '' : v; } });
  form.el.dataset.testid = 'su-form';
  form.el.classList.add('wide');
  const box = (label: string, key: keyof StartupOptions) => {
    const c = checkbox(label, o[key] as boolean, v => { (o as unknown as Record<string, boolean>)[key] = v; });
    c.input.dataset.testid = `su-${key}`;
    return h('div', { class: 'ie-row' }, c.el);
  };
  const content = h('div', { class: 'ie su', style: 'height:auto;width:470px' },
    h('div', { class: 'ie-text' }, 'These options apply each time this database is opened. Hold Shift while opening it to skip them.'),
    h('div', { class: 'ie-row' }, h('span', { class: 'ie-label su-label' }, 'Application Title:'), title),
    h('div', { class: 'ie-row' }, h('span', { class: 'ie-label su-label' }, 'Display Form:'), form.el),
    box('Display Database Window', 'showDatabaseWindow'),
    box('Display Status Bar', 'showStatusBar'),
    box('Allow Full Menus', 'allowFullMenus'),
    box('Allow Built-in Toolbars', 'allowBuiltInToolbars'),
    box('Allow Default Shortcut Menus', 'allowShortcutMenus'),
    box('Allow Special Keys (F11 shows the Database Window)', 'allowSpecialKeys'),
  );
  const v = await showDialog98(doc, {
    title: 'Startup', content, placeKey: 'su-dialog',
    buttons: [{ label: 'OK', value: 'ok', default: true }, { label: 'Cancel', value: 'cancel', cancel: true }],
  });
  return v === 'ok' ? { ...o, appTitle: o.appTitle.trim() } : null;
}
