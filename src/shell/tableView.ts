// A read-only look at a table's rows. A stand-in until the real Datasheet view (phase 2): a header row, a record selector
// column and at most MAX_ROWS rows.

import { createMdiWindow, type MdiWindow } from '@vb/ui98/mdiWindow';
import { h } from '@vb/ui98/dom';
import type { DbValue } from '../backend/vdbApi';
import type { VdbFile } from '../db/vdbFile';
import { ICONS, iconUrl } from './icons';

const MAX_ROWS = 1000;

/** SQLite identifier quoting. */
export const quoteIdent = (name: string): string => `"${name.replace(/"/g, '""')}"`;

function cellText(v: DbValue): string {
  if (v === null) return '';
  if (typeof v === 'object') return '(Binary data)';
  return String(v);
}

export async function openTableView(mdiHost: HTMLElement, vdb: VdbFile, table: string, offset: number): Promise<MdiWindow> {
  const r = await vdb.query(`SELECT * FROM ${quoteIdent(table)} LIMIT ${MAX_ROWS + 1}`);
  const win = createMdiWindow(mdiHost, {
    title: `${table} : Table`, icon: iconUrl(ICONS.table), x: 40 + offset * 22, y: 40 + offset * 22, width: 520, height: 300, resizable: true,
  });
  const head = h('tr', {}, h('th', { class: 'ds-sel' }), ...r.columns.map(c => h('th', {}, c)));
  const body = h('tbody');
  for (const row of r.rows.slice(0, MAX_ROWS)) {
    body.append(h('tr', {}, h('td', { class: 'ds-sel' }), ...row.map(v => h('td', { class: typeof v === 'number' ? 'ds-num' : '' }, cellText(v)))));
  }
  const count = Math.min(r.rows.length, MAX_ROWS);
  const more = r.rows.length > MAX_ROWS ? ` (first ${MAX_ROWS} shown)` : '';
  win.body.classList.add('ds');
  win.body.append(
    h('div', { class: 'ds-scroll' }, h('table', { class: 'ds-table' }, h('thead', {}, head), body)),
    h('div', { class: 'ds-nav' }, `Record: ${count ? 1 : 0} of ${count}${more}  —  read-only until the Datasheet view arrives`),
  );
  win.activate();
  return win;
}
