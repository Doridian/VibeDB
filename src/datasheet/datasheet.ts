// The Datasheet view of a table: an MDI child with a toolbar (save, sort, filter by selection, find, new and delete
// record), the grid, and the navigation bar at the bottom ("Record: |< < [ n ] > >| >* of N").

import { createMdiWindow, type MdiWindow } from '@vb/ui98/mdiWindow';
import { h } from '@vb/ui98/dom';
import { createToolbar } from '@vb/ui98/toolbar';
import { popupMenu, type PopupItem } from '@vb/ui98/popup';
import type { VdbFile } from '../db/vdbFile';
import type { SchemaStore } from '../schema/schemaStore';
import { ICONS, iconUrl } from '../shell/icons';
import type { DbValue } from '../backend/vdbApi';
import { DatasheetData, replaceText, type DatasheetSource } from './datasheetData';
import { DatasheetGrid } from './grid';
import { openFindWindow, type FindRequest, type FindWindow } from './findDialog';
import { messageBox98 } from '@vb/ui98/dialogs';
import { CriterionError } from './filterForm';
import { showFilterForm } from './filterFormDialog';
import { showColumnsDialog } from './columnsDialog';
import './datasheet.css';

export interface DatasheetOptions { mdiHost: HTMLElement; vdb: VdbFile; schema: SchemaStore; table?: string; source?: DatasheetSource; offset: number; onError(e: unknown): void;
  /** The toolbar's Design View button (tables only): the shell puts Table Design in this window's place. */
  openDesign?(): void }
export interface Datasheet {
  win: MdiWindow;
  refresh(): Promise<void>;
  /** saves a dirty record; false when it could not (validation) */
  commit(): Promise<boolean>;
}

interface Commands {
  save(): void; sortAsc(): void; sortDesc(): void; filterSelection(): void; filterExclude(): void; removeFilter(): void;
  hideColumns(): void; unhideColumns(): void; freezeColumns(): void; unfreezeAll(): void;
  filterForm(): void;
  find(): void; newRecord(): void; deleteRecord(): void;
}

export async function openDatasheet(o: DatasheetOptions): Promise<Datasheet> {
  const data = await DatasheetData.open(o.vdb, o.schema, o.table ?? '', o.source);
  const doc = o.mdiHost.ownerDocument;
  const winTitle = () => (o.source ? `${o.source.title} : Select Query` : `${data.def.name} : Table`);
  const win = createMdiWindow(o.mdiHost, {
    title: winTitle(), icon: iconUrl(o.source ? ICONS.query : ICONS.table), x: 40 + o.offset * 22, y: 40 + o.offset * 22, width: 560, height: 320, resizable: true,
  });
  let toolbar: { refresh(): void } = { refresh() {} };
  const nav = createNavBar();
  const grid: DatasheetGrid = new DatasheetGrid(doc, data, {
    changed: () => { nav.update(); toolbar.refresh(); },
    error: e => o.onError(e),
    contextMenu: (e, where) => showContextMenu(e, where),
    layoutChanged: layout => { if (data.layoutStorable) void o.schema.saveDatasheetLayout(data.table, layout).catch(e => o.onError(e)); },
  });

  /** Saves the current record, then changes the sort or filter and reads the records again. */
  const requery = (change: () => Promise<void>) => void grid.run(async () => {
    if (!await grid.leaveRecord()) return;
    await change();
    await grid.reset();
  });
  const field = () => grid.fields[grid.cur.col]?.name;
  const onRecord = () => grid.cur.row < data.count;
  const cmd: Commands = {
    save: () => void grid.run(async () => { await grid.leaveRecord(); grid.render(); }),
    sortAsc: () => requery(() => data.setSort({ field: field() })),
    sortDesc: () => requery(() => data.setSort({ field: field(), descending: true })),
    filterSelection: () => selectionFilter(false),
    filterExclude: () => selectionFilter(true),
    removeFilter: () => requery(() => data.removeFilterSort()),
    filterForm: () => void grid.run(() => filterByForm()),
    find: () => void grid.run(() => find()),
    hideColumns: () => grid.hideSelected(),
    unhideColumns: () => void grid.run(async () => {
      const hidden = await showColumnsDialog(doc, grid.fields.map((f, i) => ({ caption: f.caption || f.name, name: f.name, shown: !grid.isHidden(i) })));
      if (hidden) grid.setHidden(hidden);
      grid.focus();
    }),
    freezeColumns: () => grid.freezeSelected(),
    unfreezeAll: () => grid.unfreezeAll(),
    newRecord: () => void grid.run(() => grid.go(grid.newRow, 0)),
    deleteRecord: () => void grid.run(() => grid.deleteRecords()),
  };
  /** Filter By Selection: a part of the text selected in the editor filters by Like, else the cell's value must be equal. */
  function selectionFilter(exclude: boolean): void {
    const part = grid.partialSelection(), f = field();
    if (part) { requery(() => data.addFilter({ field: f, value: part.text, like: part.like, exclude })); return; }
    const v = grid.currentValue();
    requery(() => data.addFilter({ field: f, value: v, exclude }));
  }
  const writable = () => !data.readOnly;

  const toolbarEl = h('div', { class: 'ds-toolbar' });
  toolbar = createToolbar(toolbarEl, [
    ...(o.openDesign ? [
      { icon: ICONS.design, title: 'Design View', action: () => void grid.run(async () => { if (await grid.leaveRecord()) o.openDesign!(); }) },
      { separator: true as const },
    ] : []),
    { icon: ICONS.save, title: 'Save Record (Shift+Enter)', action: cmd.save, enabled: () => grid.dirty },
    { separator: true },
    { icon: ICONS.sortAsc, title: 'Sort Ascending', action: cmd.sortAsc },
    { icon: ICONS.sortDesc, title: 'Sort Descending', action: cmd.sortDesc },
    { separator: true },
    { icon: ICONS.filterSelection, title: 'Filter By Selection', action: cmd.filterSelection, enabled: onRecord },
    { icon: ICONS.filterExclude, title: 'Filter Excluding Selection', action: cmd.filterExclude, enabled: onRecord },
    { icon: ICONS.removeFilter, title: 'Remove Filter/Sort', action: cmd.removeFilter, enabled: () => data.filtered || data.sort !== null },
    { separator: true },
    { icon: ICONS.find, title: 'Find (Ctrl+F)', action: cmd.find },
    { separator: true },
    { icon: ICONS.newRecord, title: 'New Record', action: cmd.newRecord, enabled: writable },
    { icon: ICONS.deleteRecord, title: 'Delete Record', action: cmd.deleteRecord, enabled: () => writable() && onRecord() },
  ]);

  function showContextMenu(e: MouseEvent, where: 'cell' | 'header'): void {
    const items: PopupItem[] = [
      { label: 'Sort &Ascending', action: cmd.sortAsc },
      { label: 'Sort &Descending', action: cmd.sortDesc },
    ];
    if (where === 'cell') {
      items.push({ separator: true },
        { label: 'Filter By &Selection', action: cmd.filterSelection, enabled: onRecord },
        { label: 'Filter E&xcluding Selection', action: cmd.filterExclude, enabled: onRecord });
    }
    items.push({ label: 'Filter &By Form...', action: cmd.filterForm });
    if (where === 'header') {
      items.push({ separator: true },
        { label: '&Hide Columns', action: cmd.hideColumns },
        { label: '&Unhide Columns...', action: cmd.unhideColumns },
        { label: '&Freeze Columns', action: cmd.freezeColumns },
        { label: 'Unfreeze &All Columns', action: cmd.unfreezeAll });
    }
    items.push({ label: '&Remove Filter/Sort', action: cmd.removeFilter, enabled: () => data.filtered || data.sort !== null },
      { separator: true }, { label: '&Find...', shortcut: 'Ctrl+F', action: cmd.find });
    if (where === 'cell') items.push({ separator: true }, { label: 'De&lete Record', action: cmd.deleteRecord, enabled: () => writable() && onRecord() });
    popupMenu(doc, e.clientX, e.clientY, items);
  }

  async function filterByForm(): Promise<void> {
    if (!await grid.leaveRecord()) return;
    const fields = grid.fields.map(f => ({ name: f.name, caption: f.caption || f.name }));
    let tabs = data.formTabs;
    for (;;) {
      const r = await showFilterForm(doc, fields, tabs, field() ?? '');
      if (!r) break;
      try {
        if (r.action === 'remove') await data.setForm([]); else await data.setForm(r.tabs);
      } catch (e) {
        if (!(e instanceof CriterionError)) throw e;
        tabs = r.action === 'apply' ? r.tabs : [];
        await messageBox98(doc, { prompt: e.message, title: 'VibeDB', buttons: 48 });
        continue;
      }
      await grid.reset();
      break;
    }
    grid.focus();
  }

  let findWin: FindWindow | null = null;
  async function find(tab: 'find' | 'replace' = 'find'): Promise<void> {
    if (!await grid.commitField()) return;
    if (findWin) { findWin.show(tab); return; }
    const where = (opt: FindRequest) => ({ ...opt, field: opt.wholeTable ? null : grid.cur.col });
    const cellMatches = (opt: FindRequest, col: number, v: DbValue) => replaceText(data.cellText(col, v), opt, '') !== null;
    findWin = openFindWindow(doc, {
      fieldLabel: () => grid.fields[grid.cur.col].caption || grid.fields[grid.cur.col].name,
      initialText: () => (onRecord() ? data.cellText(grid.cur.col, grid.currentValue()) : ''),
      canReplace: () => writable(),
      findNext: opt => grid.run(async () => {
        if (!await grid.commitField()) return false;
        const start = { row: Math.min(grid.cur.row, data.count - 1), col: grid.cur.col };
        const hit = await data.find(where(opt), start);
        return hit !== null && await grid.go(hit.row, hit.col);
      }).then(r => r === true),
      replace: (opt, repl) => grid.run(async () => {
        // replaces in the current cell when it is a match, then goes on to the next one
        if (onRecord()) {
          const text = data.cellText(grid.cur.col, grid.currentValue());
          const next = cellMatches(opt, grid.cur.col, grid.currentValue()) ? replaceText(text, opt, repl) : null;
          if (next !== null && !await grid.replaceCurrent(next)) return false;
        }
        const start = { row: Math.min(grid.cur.row, data.count - 1), col: grid.cur.col };
        const hit = await data.find(where(opt), start);
        return hit !== null && await grid.go(hit.row, hit.col);
      }).then(r => r === true),
      replaceAll: (opt, repl) => grid.run(async () => {
        if (!await grid.leaveRecord()) return 0;
        let n = 0, from = { row: 0, col: -1 };
        for (;;) {
          const hit = await data.find(where(opt), from);
          // the search wraps around: a hit before the previous one means the end was reached
          if (!hit || hit.row < from.row || (hit.row === from.row && hit.col <= from.col)) break;
          if (!await grid.go(hit.row, hit.col)) break;
          const v = grid.currentValue();
          const next = replaceText(data.cellText(hit.col, v), opt, repl);
          if (next !== null && grid.cellEditable) {
            if (!await grid.replaceCurrent(next)) break;
            n++;
          }
          from = hit;
        }
        return n;
      }).then(r => r ?? 0),
      focusGrid: () => grid.focus(),
      onClose: () => { findWin = null; },
    });
    findWin.show(tab);
  }

  function createNavBar() {
    const pos = h('input', { type: 'text', class: 'ds-nav-pos', 'aria-label': 'Current record' });
    const count = h('span', { class: 'ds-nav-count' });
    const btn = (label: string, title: string, to: () => number, col = () => grid.cur.col) => {
      const b = h('button', { class: 'ds-nav-btn', title, onclick: () => void grid.run(() => grid.go(to(), col())) }, label);
      b.addEventListener('mousedown', e => e.preventDefault());
      return b;
    };
    const first = btn('|◀', 'First Record', () => 0);
    const prev = btn('◀', 'Previous Record', () => grid.cur.row - 1);
    const next = btn('▶', 'Next Record', () => grid.cur.row + 1);
    const last = btn('▶|', 'Last Record', () => Math.max(0, data.count - 1));
    const add = btn('▶✱', 'New Record', () => grid.newRow, () => 0);
    pos.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const n = Number(pos.value);
        if (Number.isInteger(n) && n >= 1) void grid.run(() => grid.go(Math.min(n, data.count) - 1, grid.cur.col));
        else update();
      } else if (e.key === 'Escape') { update(); grid.focus(); }
    });
    pos.addEventListener('blur', () => update());
    const el = h('div', { class: 'ds-nav' }, h('span', { class: 'ds-nav-label' }, 'Record:'), first, prev, pos, next, last, add, count);
    function update(): void {
      const row = grid.cur.row;
      pos.value = String(row + 1);
      const records = grid.rowCount - (data.readOnly ? 0 : 1);
      count.textContent = ` of ${records}${data.filtered ? ' (Filtered)' : ''}`;
      first.disabled = prev.disabled = row <= 0;
      next.disabled = row >= grid.rowCount - 1;
      last.disabled = row >= records - 1;
      add.disabled = data.readOnly;
    }
    return { el, update };
  }

  win.body.classList.add('ds');
  win.body.append(toolbarEl, grid.el, nav.el);
  win.body.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); cmd.find(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'h') { e.preventDefault(); void grid.run(() => find('replace')); }
  });
  win.el.addEventListener('mdiactivate', () => grid.focus());
  win.el.addEventListener('mdiresize', () => grid.render());

  // closing saves the record being edited first, as leaving it would; a record that cannot be saved keeps the window open
  let closing = false;
  win.onClose = () => {
    findWin?.close();
    if (closing || !grid.dirty) return true;
    void grid.run(async () => {
      if (!await grid.leaveRecord()) return;
      closing = true;
      win.close();
    });
    return false;
  };

  await grid.reset();
  win.activate();
  grid.focus();

  return {
    win,
    refresh: async () => {
      await grid.run(async () => {
        const key = data.keyOf(grid.cur.row);
        await data.reload();
        win.setTitle(winTitle());
        const at = key ? data.indexOf(key) : -1;
        await grid.reset(at >= 0 ? at : grid.cur.row);
      });
    },
    commit: async () => (await grid.run(() => grid.leaveRecord())) ?? false,
  };
}
