// The three dialogs of the Relationships window: Show Table, Edit Relationships and its Join Properties.

import { createCombo, type Combo } from '@vb/ui98/combo';
import { h } from '@vb/ui98/dom';
import { messageBox98, showDialog98 } from '@vb/ui98/dialogs';
import { parseDbError } from '../backend/vdbApi';
import type { Relationship, RelationshipField, RelationshipKind } from '../schema/relationshipTypes';

const TITLE = 'VibeDB';
const MIN_ROWS = 3;

const KIND_LABEL: Record<RelationshipKind, string> = { 'one-to-many': 'One-To-Many', 'one-to-one': 'One-To-One', indeterminate: 'Indeterminate' };

/** Show Table: pick tables (several at once with Ctrl / Shift) and Add them, as often as wanted, then Close. */
export async function showTableDialog(doc: Document, tables: string[], add: (names: string[]) => void): Promise<void> {
  const list = h('select', { multiple: true, size: '10', class: 'rel-show-list', 'data-autofocus': '' },
    ...tables.map(t => h('option', { value: t }, t)));
  const addSelected = () => {
    const names = [...list.selectedOptions].map(o => o.value);
    if (names.length) add(names);
  };
  list.addEventListener('dblclick', addSelected);
  await showDialog98(doc, {
    title: 'Show Table',
    content: h('div', { class: 'rel-dlg' }, h('div', {}, 'Tables'), list),
    buttons: [{ label: 'Add', value: 'add', action: addSelected }, { label: 'Close', value: 'close', default: true, cancel: true }],
  });
}

const JOIN_TEXT = (table: string, foreign: string): Record<1 | 2 | 3, string> => ({
  1: 'Only include rows where the joined fields from both tables are equal.',
  2: `Include ALL records from '${table}' and only those records from '${foreign}' where the joined fields are equal.`,
  3: `Include ALL records from '${foreign}' and only those records from '${table}' where the joined fields are equal.`,
});

/** Join Properties: the three classic join types as radio buttons. Resolves with the choice, or null when cancelled. */
export async function joinTypeDialog(doc: Document, table: string, foreign: string, current: 1 | 2 | 3): Promise<1 | 2 | 3 | null> {
  let chosen = current;
  const text = JOIN_TEXT(table, foreign);
  const options = ([1, 2, 3] as const).map(n => {
    const input = h('input', { type: 'radio', name: 'rel-join', id: `rel-join-${n}`, checked: n === current, 'data-autofocus': n === current ? '' : null });
    input.addEventListener('change', () => { chosen = n; });
    return h('div', { class: 'rel-join-opt' }, input, h('label', { for: `rel-join-${n}` }, `${n}. ${text[n]}`));
  });
  const content = h('div', { class: 'rel-dlg' }, h('div', {}, `Left Table Name: ${table}    Right Table Name: ${foreign}`), ...options);
  const r = await showDialog98(doc, {
    title: 'Join Properties', content,
    buttons: [{ label: 'OK', value: 'ok', default: true }, { label: 'Cancel', value: 'cancel', cancel: true }],
  });
  return r === 'ok' ? chosen : null;
}

export interface EditRelationshipOptions {
  /** The relationship as the dialog starts (a new one from a drag, or the one being edited). */
  initial: Relationship;
  isNew: boolean;
  fieldsOf(table: string): string[];
  kind(r: Relationship): Promise<RelationshipKind>;
  /** Why `r` cannot be saved (empty when it can). */
  problems(r: Relationship): Promise<string[]>;
  /** Saves `r`. A throw is shown and the dialog stays open. Without it the dialog only validates. */
  commit?(r: Relationship): Promise<void>;
}

interface Pair { primary: Combo; related: Combo }

/**
 * Edit Relationships. Resolves with the relationship the user made (names kept from `initial`), or null when cancelled.
 * The dialog stays open while there are problems (or the save fails): the message is shown over it and the user fixes
 * what was entered.
 */
export async function editRelationshipDialog(doc: Document, o: EditRelationshipOptions): Promise<Relationship | null> {
  return showEdit(doc, o, o.initial);
}

async function showEdit(doc: Document, o: EditRelationshipOptions, start: Relationship): Promise<Relationship | null> {
  let joinType = start.joinType;
  const kindText = h('span', { class: 'rel-kind' });
  const enforce = h('input', { type: 'checkbox', id: 'rel-enforce', checked: start.enforce });
  const cascadeUpdate = h('input', { type: 'checkbox', id: 'rel-cupdate', checked: start.enforce && start.cascadeUpdate });
  const cascadeDelete = h('input', { type: 'checkbox', id: 'rel-cdelete', checked: start.enforce && start.cascadeDelete });
  const syncCascade = () => {
    cascadeUpdate.disabled = cascadeDelete.disabled = !enforce.checked;
    if (!enforce.checked) cascadeUpdate.checked = cascadeDelete.checked = false;
  };

  const blank = [''];
  const primaryItems = [...blank, ...o.fieldsOf(start.table)], relatedItems = [...blank, ...o.fieldsOf(start.foreignTable)];
  const pairs: Pair[] = [];
  const grid = h('div', { class: 'rel-dlg-grid' },
    h('div', { class: 'rel-dlg-head' }, 'Table/Query:'), h('div', { class: 'rel-dlg-head' }, 'Related Table/Query:'),
    h('div', {}, start.table), h('div', {}, start.foreignTable));
  const rows = Math.max(MIN_ROWS, start.fields.length + 1);
  for (let i = 0; i < rows; i++) {
    const f = start.fields[i];
    const primary = createCombo({ items: primaryItems, value: f?.field ?? '', onChange: () => void syncKind() });
    const related = createCombo({ items: relatedItems, value: f?.foreignField ?? '', onChange: () => void syncKind() });
    pairs.push({ primary, related });
    grid.append(primary.el, related.el);
  }

  const collect = (): { relationship: Relationship; incomplete: boolean } => {
    const fields: RelationshipField[] = [];
    let incomplete = false;
    for (const p of pairs) {
      const a = p.primary.getValue(), b = p.related.getValue();
      if (a && b) fields.push({ field: a, foreignField: b });
      else if (a || b) incomplete = true;
    }
    const on = enforce.checked;
    return {
      incomplete,
      relationship: { ...start, fields, enforce: on, cascadeUpdate: on && cascadeUpdate.checked, cascadeDelete: on && cascadeDelete.checked, joinType },
    };
  };

  let kindSeq = 0;
  async function syncKind(): Promise<void> {
    const seq = ++kindSeq;
    const { relationship } = collect();
    if (!relationship.fields.length) { kindText.textContent = ''; return; }
    const kind = await o.kind(relationship);
    if (seq === kindSeq) kindText.textContent = KIND_LABEL[kind];
  }

  enforce.addEventListener('change', syncCascade);
  syncCascade();
  void syncKind();

  const check = (input: HTMLInputElement, text: string, cls = '') =>
    h('div', { class: cls }, input, h('label', { for: input.id }, text));
  const joinButton = h('button', { type: 'button', onclick: () => void pickJoin() }, 'Join Type...');
  async function pickJoin(): Promise<void> {
    const t = await joinTypeDialog(doc, start.table, start.foreignTable, joinType);
    if (t) joinType = t;
  }
  const content = h('div', { class: 'rel-dlg' },
    grid,
    h('div', { class: 'rel-dlg-opts' },
      check(enforce, 'Enforce Referential Integrity'),
      check(cascadeUpdate, 'Cascade Update Related Fields', 'rel-sub'),
      check(cascadeDelete, 'Cascade Delete Related Records', 'rel-sub')),
    h('div', { class: 'rel-dlg-foot' }, h('div', {}, 'Relationship Type: ', kindText), joinButton));

  let accepted: Relationship | null = null;
  let busy = false;
  const ok = async (button: HTMLButtonElement) => {
    if (busy) return;
    busy = true;
    try {
      const { relationship, incomplete } = collect();
      const problems = incomplete ? ['Select a field on both sides of every pair, or clear the pair.'] : await o.problems(relationship);
      if (problems.length) {
        await messageBox98(doc, { prompt: problems.join('\n'), title: TITLE, buttons: 48 });
        return;
      }
      if (o.commit) {
        try {
          await o.commit(relationship);
        } catch (e) {
          await messageBox98(doc, { prompt: parseDbError(e).message, title: TITLE, buttons: 16 });
          return;
        }
      }
      accepted = relationship;
      (button.parentElement!.querySelector('button:last-child') as HTMLButtonElement).click();   // closes the dialog (its Cancel button)
    } finally {
      busy = false;
    }
  };
  await showDialog98(doc, {
    title: 'Edit Relationships', content,
    buttons: [
      { label: o.isNew ? 'Create' : 'OK', value: 'ok', default: true, action: b => void ok(b) },
      { label: 'Cancel', value: 'cancel', cancel: true },
    ],
  });
  return accepted;
}
