// Find (Ctrl+F): Find What, Look In (the current field or the whole table), Match, Match Case. Find Next moves the
// datasheet's current cell to the next match and the dialog stays open for the next one.

import { h } from '@vb/ui98/dom';
import { createCombo } from '@vb/ui98/combo';
import { messageBox98, showDialog98 } from '@vb/ui98/dialogs';
import type { FindMatch, FindOptions } from './datasheetData';

const MATCH_LABEL: Record<FindMatch, string> = { whole: 'Whole Field', any: 'Any Part of Field', start: 'Start of Field' };

/** What the dialog remembers between uses (in this session). */
const last: { what: string; match: FindMatch; matchCase: boolean; wholeTable: boolean } = { what: '', match: 'whole', matchCase: false, wholeTable: false };

/** Shows the Find dialog; `findNext` moves to the next match and resolves false when there is none. */
export async function showFindDialog(doc: Document, fieldLabel: string, initial: string, findNext: (o: Omit<FindOptions, 'field'> & { wholeTable: boolean }) => Promise<boolean>): Promise<void> {
  const what = h('input', { type: 'text', class: 'ds-find-what', value: initial || last.what, 'data-autofocus': '' });
  const lookIn = createCombo({ items: [fieldLabel, 'Whole table'], value: last.wholeTable ? 'Whole table' : fieldLabel });
  const match = createCombo({ items: Object.values(MATCH_LABEL), value: MATCH_LABEL[last.match] });
  const matchCase = h('input', { type: 'checkbox', id: 'ds-find-case', checked: last.matchCase });
  const content = h('div', { class: 'ds-find' },
    h('label', {}, 'Find What:'), what,
    h('label', {}, 'Look In:'), lookIn.el,
    h('label', {}, 'Match:'), match.el,
    h('span'), h('span', { class: 'ds-find-case' }, matchCase, h('label', { for: 'ds-find-case' }, 'Match Case')));
  const options = () => {
    const m = (Object.keys(MATCH_LABEL) as FindMatch[]).find(k => MATCH_LABEL[k] === match.getValue()) ?? 'whole';
    Object.assign(last, { what: what.value, match: m, matchCase: matchCase.checked, wholeTable: lookIn.getValue() === 'Whole table' });
    return { what: last.what, match: m, matchCase: last.matchCase, wholeTable: last.wholeTable };
  };
  await showDialog98(doc, {
    title: 'Find', content, buttonsSide: true,
    buttons: [
      {
        label: 'Find Next', value: 'next', default: true,
        action: () => void (async () => {
          if (!what.value) return;
          if (!await findNext(options())) {
            await messageBox98(doc, { prompt: 'VibeDB finished searching the records. The search item was not found.', title: 'VibeDB', buttons: 64 });
          }
          what.focus();
        })(),
      },
      { label: 'Cancel', value: 'cancel', cancel: true },
    ],
  });
}
