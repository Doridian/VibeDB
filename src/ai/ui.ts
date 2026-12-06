// The AI dialogs: the description box, the review of a proposed database, and the summary of what was built.

import { messageBox98, showDialog98 } from '@vb/ui98/dialogs';
import { h } from '@vb/ui98/dom';
import { validName } from '../schema/ddl';
import { DATA_TYPES, DATA_TYPE_LABEL, type DataType } from '../schema/types';
import type { BuildReport } from './build';
import { AI_TITLE } from './client';
import { renameField, renameTable, type Proposal } from './proposal';
import './ai.css';

const lc = (s: string) => s.toLowerCase();

export const EXAMPLE_DESCRIPTION = 'a lending library with members, books, loans and fines';

/** "Describe your database": a text box; null when cancelled. */
export async function describeDialog(doc: Document): Promise<string | null> {
  const box = h('textarea', { class: 'vdb-ai-prompt', rows: 5, 'data-autofocus': '', 'data-testid': 'ai-describe', placeholder: `For example: ${EXAMPLE_DESCRIPTION}` }) as HTMLTextAreaElement;
  const content = h('div', { class: 'vdb-ai-describe' },
    h('div', {}, 'Describe the database you want in a sentence or two. The AI proposes tables, fields and relationships; you review them before anything is created.'), box);
  for (;;) {
    const v = await showDialog98(doc, {
      title: 'New Database from Description', content,
      buttons: [{ label: 'Propose', value: 'ok', default: true }, { label: 'Cancel', value: 'cancel', cancel: true }],
    });
    if (v !== 'ok') return null;
    if (box.value.trim()) return box.value.trim();
    await messageBox98(doc, { prompt: 'Type a description of the database first.', title: AI_TITLE, buttons: 48 });
  }
}

/** "Ask...": what the query should find; null when cancelled. */
export async function askQueryDialog(doc: Document): Promise<string | null> {
  const box = h('textarea', { class: 'vdb-ai-prompt', rows: 4, 'data-autofocus': '', 'data-testid': 'ai-ask', placeholder: 'For example: customers from London who ordered more than 1000 in total' }) as HTMLTextAreaElement;
  const content = h('div', { class: 'vdb-ai-describe' }, h('div', {}, 'What should the query find? The AI writes the SQL; you run it yourself.'), box);
  for (;;) {
    const v = await showDialog98(doc, {
      title: 'Ask for a Query', content,
      buttons: [{ label: 'Write SQL', value: 'ok', default: true }, { label: 'Cancel', value: 'cancel', cancel: true }],
    });
    if (v !== 'ok') return null;
    if (box.value.trim()) return box.value.trim();
    await messageBox98(doc, { prompt: 'Type what the query should find first.', title: AI_TITLE, buttons: 48 });
  }
}

let ids = 0;
/** A checkbox with its label as a sibling (the theme draws the box on the label; a box inside its label is invisible). */
function check(checked: boolean, onChange: (v: boolean) => void, disabled = false, label: Node | string = ''): HTMLElement {
  const id = `vdb-ai-check-${++ids}`;
  const c = h('input', { type: 'checkbox', checked, disabled, id }) as HTMLInputElement;
  c.addEventListener('change', () => onChange(c.checked));
  return h('span', { class: 'dlgform98-check vdb-ai-check' }, c, h('label', { for: id }, label));
}

/** An input that renames: `commit` returns the accepted name (or the old one when refused). */
function nameInput(value: string, commit: (name: string) => string, testid?: string): HTMLInputElement {
  const i = h('input', { type: 'text', class: 'dlg98-input vdb-ai-name', value, 'data-testid': testid, maxlength: 64 }) as HTMLInputElement;
  i.addEventListener('change', () => { i.value = commit(i.value.trim()); });
  return i;
}

/**
 * The review dialog: tables and fields with checkboxes and editable names, relationships, sample rows and saved queries.
 * Edits the proposal in place. Resolves true on Create, false when cancelled.
 */
export async function reviewDialog(doc: Document, proposal: Proposal, problems: string[], description: string): Promise<boolean> {
  const root = h('div', { class: 'vdb-ai-review', 'data-testid': 'ai-review' });
  const relList = h('div', { class: 'vdb-ai-section' });
  const sampleList = h('div', { class: 'vdb-ai-section' });

  const renderRels = () => {
    relList.replaceChildren(h('div', { class: 'vdb-ai-head' }, 'Relationships'));
    if (!proposal.relationships.length) relList.append(h('div', { class: 'vdb-ai-dim' }, 'None proposed.'));
    for (const r of proposal.relationships) {
      relList.append(h('div', { class: 'vdb-ai-row' }, check(r.include, v => { r.include = v; }, false, `${r.table}.${r.field} 1 : many ${r.foreignTable}.${r.foreignField}`),
        h('span', { class: 'vdb-ai-dim' }, ` ${r.enforce ? 'enforced' : 'not enforced'}${r.cascadeUpdate ? ', cascade update' : ''}${r.cascadeDelete ? ', cascade delete' : ''}`)));
    }
  };
  const renderSamples = () => {
    sampleList.replaceChildren(h('div', { class: 'vdb-ai-head' }, 'Sample data'));
    if (!proposal.samples.length) sampleList.append(h('div', { class: 'vdb-ai-dim' }, 'None proposed.'));
    for (const s of proposal.samples) {
      sampleList.append(h('div', { class: 'vdb-ai-row' }, check(s.include, v => { s.include = v; }, false, `${s.table}: ${s.rows.length} row${s.rows.length === 1 ? '' : 's'}`)));
    }
  };

  if (problems.length) {
    root.append(h('details', { class: 'vdb-ai-problems', 'data-testid': 'ai-problems' },
      h('summary', {}, `${problems.length} thing${problems.length === 1 ? ' was' : 's were'} repaired or skipped`),
      h('ul', {}, ...problems.map(p => h('li', {}, p)))));
  }
  root.append(h('div', { class: 'vdb-ai-head' }, 'Tables and fields'));
  for (const t of proposal.tables) {
    const fieldRows = h('div', { class: 'vdb-ai-fields' });
    const tname = nameInput(t.name, name => {
      if (name === t.name) return t.name;
      if (!validName(name) || /^(vdb_|sqlite_)/i.test(name) || proposal.tables.some(x => x !== t && lc(x.name) === lc(name))) return t.name;
      renameTable(proposal, t.name, name);
      t.name = name;
      renderRels(); renderSamples();
      return name;
    }, 'ai-table-name');
    for (const f of t.fields) {
      const isKey = () => t.primaryKey.some(k => lc(k) === lc(f.name));
      const type = h('select', { class: 'vdb-ai-type' }, ...DATA_TYPES.map(d => h('option', { value: d, selected: d === f.type }, DATA_TYPE_LABEL[d]))) as HTMLSelectElement;
      type.addEventListener('change', () => { f.type = type.value as DataType; if (f.type === 'text' && !f.size) f.size = 50; if (f.type === 'number' && !f.numberSize) f.numberSize = 'long'; });
      const fname = nameInput(f.name, name => {
        if (name === f.name) return f.name;
        if (!validName(name) || t.fields.some(x => x !== f && lc(x.name) === lc(name))) return f.name;
        renameField(proposal, t.name, f.name, name);
        f.name = name;
        renderRels();
        return name;
      }, 'ai-field-name');
      fieldRows.append(h('div', { class: 'vdb-ai-frow' }, check(f.include || isKey(), v => { f.include = v; }, isKey()), fname, type,
        h('span', { class: 'vdb-ai-dim' }, [isKey() ? 'key' : '', f.required ? 'required' : '', f.validationRule ? `rule ${f.validationRule}` : ''].filter(Boolean).join(', '))));
    }
    const open = proposal.tables.length <= 3;
    fieldRows.style.display = open ? '' : 'none';
    const toggle = h('button', { type: 'button', class: 'vdb-ai-toggle', 'aria-label': 'Show fields' }, open ? '-' : '+') as HTMLButtonElement;
    toggle.addEventListener('click', () => {
      const show = fieldRows.style.display === 'none';
      fieldRows.style.display = show ? '' : 'none';
      toggle.textContent = show ? '-' : '+';
    });
    root.append(h('div', { class: 'vdb-ai-table' },
      h('div', { class: 'vdb-ai-frow' }, toggle, check(t.include, v => { t.include = v; }), tname,
        h('span', { class: 'vdb-ai-dim' }, `${t.fields.length} fields${t.description ? ` - ${t.description}` : ''}`)),
      fieldRows));
  }
  renderRels(); renderSamples();
  root.append(relList, sampleList);
  const queries = h('div', { class: 'vdb-ai-section' }, h('div', { class: 'vdb-ai-head' }, 'Saved queries'));
  if (!proposal.queries.length) queries.append(h('div', { class: 'vdb-ai-dim' }, 'None proposed.'));
  for (const q of proposal.queries) queries.append(h('div', { class: 'vdb-ai-row', title: q.sql }, check(q.include, v => { q.include = v; }, false, q.name), h('span', { class: 'vdb-ai-dim' }, ` ${q.sql.replace(/\s+/g, ' ').slice(0, 90)}`)));
  root.append(queries);

  const content = h('div', { class: 'vdb-ai-reviewbox' }, h('div', { class: 'vdb-ai-intro' }, `Proposal for: ${description}`), root);
  const v = await showDialog98(doc, {
    title: 'Review the Proposed Database', content, resizable: true, placeKey: 'vdb-ai-review',
    buttons: [{ label: 'Create', value: 'ok', default: true }, { label: 'Cancel', value: 'cancel', cancel: true }],
  });
  return v === 'ok';
}

/** What was built, and what was skipped. */
export function reportDialog(doc: Document, r: BuildReport): Promise<number> {
  const lines = [`Created ${r.tables.length} table${r.tables.length === 1 ? '' : 's'}, ${r.relationships} relationship${r.relationships === 1 ? '' : 's'}, ${r.rows} sample row${r.rows === 1 ? '' : 's'} and ${r.queries.length} saved quer${r.queries.length === 1 ? 'y' : 'ies'}.`];
  if (r.messages.length) lines.push('', 'Left out or changed:', ...r.messages.map(m => `- ${m}`));
  return messageBox98(doc, { prompt: lines.join('\n'), title: AI_TITLE, buttons: r.messages.length ? 48 : 64 });
}
