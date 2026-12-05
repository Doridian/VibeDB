// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openRelationshipsWindow, type RelationshipsWindow } from '../src/relationships/relationshipsWindow';
import { newField, type TableDef } from '../src/schema/types';
import type { Relationship } from '../src/schema/relationshipTypes';
import { FakeRelationshipApi } from './support/fakeRelationshipApi';

const def = (name: string, fields: string[], pk?: string): TableDef => ({
  name, fields: fields.map(f => newField(f)),
  indexes: pk ? [{ name: 'PrimaryKey', primary: true, unique: true, fields: [{ name: pk }] }] : [],
});
const DEFS: Record<string, TableDef> = {
  Customers: def('Customers', ['ID', 'Name'], 'ID'),
  Orders: def('Orders', ['ID', 'CustomerID', 'Total'], 'ID'),
  Items: def('Items', ['ID', 'OrderID']),
};

let host: HTMLElement;
let api: FakeRelationshipApi;
let errors: unknown[];
let designs: string[];

const box = (name: string, x: number) => ({ name, x, y: 10, width: 150, height: 100 });
const relOf = (over: Partial<Relationship> = {}): Relationship => ({
  name: 'CustomersOrders', table: 'Customers', foreignTable: 'Orders', fields: [{ field: 'ID', foreignField: 'CustomerID' }],
  enforce: true, cascadeUpdate: false, cascadeDelete: false, joinType: 1, ...over,
});

const open = (): Promise<RelationshipsWindow> => openRelationshipsWindow({
  mdiHost: host, api,
  tables: async () => Object.keys(DEFS),
  tableDef: async n => DEFS[n] ?? null,
  openDesign: n => designs.push(n),
  onError: e => errors.push(e),
});

const field = (w: RelationshipsWindow, table: string, name: string) =>
  w.win.body.querySelector<HTMLElement>(`.rel-list[data-table="${table}"] .rel-field[data-field="${name}"]`)!;
const mouse = (el: Element, type: string) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX: 5, clientY: 5 }));
const dragField = (from: HTMLElement, to: HTMLElement) => { mouse(from, 'mousedown'); mouse(to, 'mouseup'); };
const tool = (w: RelationshipsWindow, title: string) => w.win.body.querySelector<HTMLButtonElement>(`button[title="${title}"]`)!;

/** Presses the button named `label` of the dialog that is (or soon will be) open. */
async function press(label: string, text?: RegExp): Promise<void> {
  await vi.waitFor(() => {
    const overlay = [...document.querySelectorAll('.dlg98-overlay')].pop();
    if (!overlay) throw new Error('no dialog');
    if (text && !text.test(overlay.textContent ?? '')) throw new Error(`dialog says: ${overlay.textContent}`);
    const b = [...overlay.querySelectorAll('button')].find(x => x.textContent === label);
    if (!b) throw new Error(`no ${label} button`);
    b.click();
  });
}
const dialogCount = () => document.querySelectorAll('.dlg98-overlay').length;
const lineEls = (w: RelationshipsWindow) => [...w.win.body.querySelectorAll('.rel-link')];

beforeEach(() => {
  host = document.createElement('div');
  document.body.replaceChildren(host);
  api = new FakeRelationshipApi();
  errors = [];
  designs = [];
});

describe('opening', () => {
  it('shows the lists of the layout, with the key fields bold and a * row first', async () => {
    api.layoutData = { tables: [box('Customers', 10), box('Orders', 300)] };
    const w = await open();
    expect(w.win.body.querySelectorAll('.rel-list')).toHaveLength(2);
    const rows = [...w.win.body.querySelectorAll('.rel-list[data-table=Orders] .rel-field')];
    expect(rows.map(r => r.textContent)).toEqual(['*', 'ID', 'CustomerID', 'Total']);
    expect(field(w, 'Orders', 'ID').classList.contains('rel-key')).toBe(true);
    expect(field(w, 'Orders', 'Total').classList.contains('rel-key')).toBe(false);
    expect(w.dirty).toBe(false);
    expect(host.querySelector('.title-bar-text')?.textContent).toBe('Relationships');
  });

  it('adds tables of relationships that have no layout entry, without making the layout dirty', async () => {
    api.layoutData = { tables: [box('Customers', 10)] };
    api.rels = [relOf()];
    const w = await open();
    expect(w.win.body.querySelector('.rel-list[data-table=Orders]')).toBeTruthy();
    expect(w.dirty).toBe(false);
  });

  it('draws a line with 1 and infinity for an enforced relationship, and plain for an unenforced one', async () => {
    api.rels = [relOf(), relOf({ name: 'Plain', table: 'Orders', foreignTable: 'Items', enforce: false, fields: [{ field: 'ID', foreignField: 'OrderID' }] })];
    const w = await open();
    const [enforced, plain] = lineEls(w);
    expect([...enforced.querySelectorAll('text')].map(t => t.textContent)).toEqual(['1', '∞']);
    expect(plain.querySelectorAll('text')).toHaveLength(0);
  });

  it('shows 1 and 1 for a one-to-one relationship', async () => {
    api.kindResult = 'one-to-one';
    api.rels = [relOf()];
    const w = await open();
    expect([...lineEls(w)[0].querySelectorAll('text')].map(t => t.textContent)).toEqual(['1', '1']);
  });

  it('asks for tables when there is nothing to show', async () => {
    const w = await open();
    await press('Close', undefined);
    expect(w.win.body.querySelectorAll('.rel-list')).toHaveLength(0);
  });

  it('Show Table adds the selected tables, and one already shown gets a copy (Customers_1)', async () => {
    api.layoutData = { tables: [box('Customers', 10)] };
    const w = await open();
    tool(w, 'Show Table').click();
    await vi.waitFor(() => expect(dialogCount()).toBe(1));
    const options = [...document.querySelectorAll<HTMLOptionElement>('.rel-show-list option')];
    options.filter(o => o.value !== 'Items').forEach(o => { o.selected = true; });
    await press('Add');
    await vi.waitFor(() => expect(w.win.body.querySelectorAll('.rel-list')).toHaveLength(3));
    await press('Close');
    expect(w.dirty).toBe(true);
    expect([...w.win.body.querySelectorAll('.rel-list')].map(l => (l as HTMLElement).dataset.table).sort()).toEqual(['Customers', 'Customers_1', 'Orders']);
    expect([...w.win.body.querySelectorAll('.rel-list[data-table=Customers_1] .rel-field')].map(r => r.textContent)).toEqual(['*', 'ID', 'Name']);
  });
});

describe('creating relationships', () => {
  beforeEach(() => { api.layoutData = { tables: [box('Customers', 10), box('Orders', 300)] }; });

  it('drag from the primary field to the related field opens Edit Relationships and Create saves it', async () => {
    const w = await open();
    dragField(field(w, 'Customers', 'ID'), field(w, 'Orders', 'CustomerID'));
    await vi.waitFor(() => expect(dialogCount()).toBe(1));
    const dlg = document.querySelector('.dlg98-overlay')!;
    expect(dlg.textContent).toContain('Edit Relationships');
    expect(dlg.textContent).toContain('Relationship Type');
    const cascade = dlg.querySelector<HTMLInputElement>('#rel-cdelete')!;
    expect(cascade.disabled).toBe(true);
    const enforce = dlg.querySelector<HTMLInputElement>('#rel-enforce')!;
    enforce.checked = true;
    enforce.dispatchEvent(new Event('change'));
    expect(cascade.disabled).toBe(false);
    cascade.checked = true;
    await press('Create');
    await vi.waitFor(() => expect(api.saved).toHaveLength(1));
    expect(api.saved[0].original).toBeUndefined();
    expect(api.saved[0].r).toEqual({
      name: 'CustomersOrders', table: 'Customers', foreignTable: 'Orders', fields: [{ field: 'ID', foreignField: 'CustomerID' }],
      enforce: true, cascadeUpdate: false, cascadeDelete: true, joinType: 1,
    });
    await vi.waitFor(() => expect(lineEls(w)).toHaveLength(1));
  });

  it('dragging the other way makes the table dragged from the primary one', async () => {
    const w = await open();
    dragField(field(w, 'Orders', 'CustomerID'), field(w, 'Customers', 'ID'));
    await press('Create');
    await vi.waitFor(() => expect(api.saved).toHaveLength(1));
    expect(api.saved[0].r).toMatchObject({ table: 'Orders', foreignTable: 'Customers', fields: [{ field: 'CustomerID', foreignField: 'ID' }] });
  });

  it('the Join Type button changes the join type', async () => {
    const w = await open();
    dragField(field(w, 'Customers', 'ID'), field(w, 'Orders', 'CustomerID'));
    await press('Join Type...');
    await vi.waitFor(() => expect(document.querySelector('#rel-join-2')).toBeTruthy());
    const two = document.querySelector<HTMLInputElement>('#rel-join-2')!;
    two.checked = true;
    two.dispatchEvent(new Event('change'));
    await press('OK', /Join Properties/);
    await press('Create');
    await vi.waitFor(() => expect(api.saved[0]?.r.joinType).toBe(2));
  });

  it('problems are shown and the dialog stays; Cancel saves nothing', async () => {
    api.problemList = ['No unique index on Customers.ID'];
    const w = await open();
    dragField(field(w, 'Customers', 'ID'), field(w, 'Orders', 'CustomerID'));
    await press('Create');
    await press('OK', /No unique index/);
    await vi.waitFor(() => expect(document.querySelector('.dlg98-overlay')?.textContent).toContain('Edit Relationships'));
    expect(api.saved).toHaveLength(0);
    await press('Cancel');
    await vi.waitFor(() => expect(dialogCount()).toBe(0));
    expect(api.saved).toHaveLength(0);
    expect(errors).toEqual([]);
  });

  it('dropping on the same field, or the * row, does nothing', async () => {
    const w = await open();
    dragField(field(w, 'Customers', 'ID'), field(w, 'Customers', 'ID'));
    dragField(field(w, 'Customers', 'ID'), field(w, 'Orders', '*'));
    await new Promise(r => setTimeout(r, 20));
    expect(dialogCount()).toBe(0);
  });

  it('a self join works from one list', async () => {
    DEFS.Staff = def('Staff', ['ID', 'BossID'], 'ID');
    api.layoutData = { tables: [box('Staff', 10)] };
    const w = await open();
    dragField(field(w, 'Staff', 'ID'), field(w, 'Staff', 'BossID'));
    await press('Create');
    await vi.waitFor(() => expect(api.saved[0]?.r).toMatchObject({ table: 'Staff', foreignTable: 'Staff' }));
    delete DEFS.Staff;
  });
});

describe('editing and deleting', () => {
  beforeEach(() => { api.rels = [relOf()]; });

  it('double-clicking a line edits it, saving under its original name', async () => {
    const w = await open();
    lineEls(w)[0].querySelector('.rel-line-hit')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await vi.waitFor(() => expect(dialogCount()).toBe(1));
    expect(document.querySelector<HTMLInputElement>('#rel-enforce')!.checked).toBe(true);
    await press('OK', /Edit Relationships/);
    await vi.waitFor(() => expect(api.saved).toHaveLength(1));
    expect(api.saved[0].original).toBe('CustomersOrders');
  });

  it('Delete on a selected line asks, and removes it when confirmed', async () => {
    const w = await open();
    mouse(lineEls(w)[0].querySelector('.rel-line-hit')!, 'mousedown');
    expect(lineEls(w)[0].classList.contains('rel-selected')).toBe(true);
    w.win.body.querySelector('.rel-canvas')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    await press('Yes', /permanently delete the selected relationship/);
    await vi.waitFor(() => expect(api.removed).toEqual(['CustomersOrders']));
    await vi.waitFor(() => expect(lineEls(w)).toHaveLength(0));
  });

  it('answering No keeps the relationship', async () => {
    const w = await open();
    mouse(lineEls(w)[0].querySelector('.rel-line-hit')!, 'mousedown');
    tool(w, 'Delete').click();
    await press('No');
    await new Promise(r => setTimeout(r, 20));
    expect(api.removed).toEqual([]);
    expect(lineEls(w)).toHaveLength(1);
  });
});

describe('layout', () => {
  beforeEach(() => {
    api.layoutData = { tables: [box('Customers', 10), box('Orders', 300)] };
    api.rels = [relOf(), relOf({ name: 'OI', table: 'Orders', foreignTable: 'Items', fields: [{ field: 'ID', foreignField: 'OrderID' }] })];
  });

  it('dragging a title moves the list and the line follows', async () => {
    const w = await open();
    const d = () => lineEls(w)[0].querySelector('.rel-line')!.getAttribute('d');
    const before = d();
    const title = w.win.body.querySelector<HTMLElement>('.rel-list[data-table=Customers] .rel-list-title')!;
    title.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 0, clientY: 0 }));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 30, clientY: 40 }));
    document.dispatchEvent(new MouseEvent('mouseup'));
    expect(w.win.body.querySelector<HTMLElement>('.rel-list[data-table=Customers]')!.style.left).toBe('40px');
    expect(d()).not.toBe(before);
    expect(w.dirty).toBe(true);
    await w.saveLayout();
    expect(w.dirty).toBe(false);
    expect(api.layoutSaves[0].tables.find(t => t.name === 'Customers')).toMatchObject({ x: 40, y: 50 });
  });

  it('Show Direct Relationships adds the related tables of the selected list', async () => {
    api.layoutData = { tables: [box('Orders', 10)] };
    api.rels = [relOf(), relOf({ name: 'OI', table: 'Orders', foreignTable: 'Items', fields: [{ field: 'ID', foreignField: 'OrderID' }] })];
    const w = await open();
    api.layoutData = { tables: [] };
    w.win.body.querySelector('.rel-list[data-table=Orders]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    tool(w, 'Show Direct Relationships').click();
    await vi.waitFor(() => expect(w.win.body.querySelectorAll('.rel-list')).toHaveLength(3));
    expect(errors).toEqual([]);
  });

  it('Clear Layout asks first, removes only the lists, and closing then asks to save the layout', async () => {
    const w = await open();
    tool(w, 'Clear Layout').click();
    await press('No');
    await new Promise(r => setTimeout(r, 10));
    expect(w.win.body.querySelectorAll('.rel-list')).toHaveLength(3);

    tool(w, 'Clear Layout').click();
    await press('Yes');
    await vi.waitFor(() => expect(w.win.body.querySelectorAll('.rel-list')).toHaveLength(0));
    expect(api.removed).toEqual([]);
    expect(w.dirty).toBe(true);

    w.win.close();
    await press('Yes', /save changes to the layout of 'Relationships'/);
    await vi.waitFor(() => expect(host.querySelector('.mdi98')).toBeNull());
    expect(api.layoutSaves).toHaveLength(1);
    expect(api.layoutSaves[0].tables).toEqual([]);
  });

  it('closing with a changed layout and answering No or Cancel', async () => {
    const w = await open();
    tool(w, 'Clear Layout').click();
    await press('Yes');
    w.win.close();
    await press('Cancel');
    await new Promise(r => setTimeout(r, 10));
    expect(host.querySelector('.mdi98')).not.toBeNull();
    w.win.close();
    await press('No');
    await vi.waitFor(() => expect(host.querySelector('.mdi98')).toBeNull());
    expect(api.layoutSaves).toHaveLength(0);
  });

  it('closes without asking when the layout is unchanged', async () => {
    const w = await open();
    w.win.close();
    expect(host.querySelector('.mdi98')).toBeNull();
    expect(dialogCount()).toBe(0);
  });

  it('the context menu of a list opens Table Design', async () => {
    const w = await open();
    w.win.body.querySelector('.rel-list[data-table=Orders]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    [...document.querySelectorAll<HTMLElement>('.menu98-item')].find(i => i.textContent?.includes('Table Design'))!.click();
    expect(designs).toEqual(['Orders']);
  });
});

describe('copies of a list, for relationships of a table with itself', () => {
  beforeEach(() => { DEFS.Staff = def('Staff', ['ID', 'BossID'], 'ID'); });

  it('a relationship between a list and its copy is one on the real table, and the copy persists', async () => {
    api.layoutData = { tables: [box('Staff', 10)] };
    const w = await open();
    tool(w, 'Show Table').click();
    await vi.waitFor(() => expect(dialogCount()).toBe(1));
    [...document.querySelectorAll<HTMLOptionElement>('.rel-show-list option')].find(o => o.value === 'Staff')!.selected = true;
    await press('Add');
    await vi.waitFor(() => expect(w.win.body.querySelectorAll('.rel-list')).toHaveLength(2));
    await press('Close');
    dragField(field(w, 'Staff', 'ID'), field(w, 'Staff_1', 'BossID'));
    await press('Create');
    await vi.waitFor(() => expect(api.saved[0]?.r).toMatchObject({ table: 'Staff', foreignTable: 'Staff', fields: [{ field: 'ID', foreignField: 'BossID' }] }));
    await vi.waitFor(() => expect(lineEls(w)).toHaveLength(1));
    const x = (box: string) => (w.win.body.querySelector(`.rel-list[data-table=${box}]`) as HTMLElement).style.left;
    expect(x('Staff')).not.toBe(x('Staff_1'));
    await w.saveLayout();
    expect(api.layoutSaves[0].tables.map(t => [t.name, t.table])).toEqual([['Staff', undefined], ['Staff_1', 'Staff']]);
    // reopening restores the copy
    document.body.replaceChildren(host = document.createElement('div'));
    api.layoutData = api.layoutSaves[0];
    const again = await open();
    expect(again.win.body.querySelectorAll('.rel-list')).toHaveLength(2);
    expect(lineEls(again)).toHaveLength(1);
    delete DEFS.Staff;
  });
});

describe('field pairs and key fields', () => {
  it('draws one line for each pair of fields of a relationship', async () => {
    DEFS.Pairs = def('Pairs', ['A', 'B'], 'A');
    DEFS.Kids = def('Kids', ['A', 'B']);
    api.layoutData = { tables: [box('Pairs', 10), box('Kids', 300)] };
    api.rels = [relOf({ name: 'PK', table: 'Pairs', foreignTable: 'Kids', fields: [{ field: 'A', foreignField: 'A' }, { field: 'B', foreignField: 'B' }] })];
    const w = await open();
    expect(lineEls(w)).toHaveLength(1);
    expect(lineEls(w)[0].querySelectorAll('.rel-line')).toHaveLength(2);
    expect(lineEls(w)[0].querySelectorAll('text')).toHaveLength(2);
    delete DEFS.Pairs; delete DEFS.Kids;
  });

  it('shows the fields of a unique index in bold too', async () => {
    DEFS.Uniq = { name: 'Uniq', fields: [newField('ID'), newField('Code'), newField('Note')], indexes: [
      { name: 'PrimaryKey', primary: true, unique: true, fields: [{ name: 'ID' }] }, { name: 'Code', unique: true, fields: [{ name: 'Code' }] }] };
    api.layoutData = { tables: [box('Uniq', 10)] };
    const w = await open();
    expect(field(w, 'Uniq', 'ID').classList.contains('rel-key')).toBe(true);
    expect(field(w, 'Uniq', 'Code').classList.contains('rel-key')).toBe(true);
    expect(field(w, 'Uniq', 'Note').classList.contains('rel-key')).toBe(false);
    delete DEFS.Uniq;
  });
});

describe('dragging and the dialog', () => {
  beforeEach(() => { api.layoutData = { tables: [box('Customers', 10), box('Orders', 300)] }; });

  it('lights up the field under a dragged field, but not the * row', async () => {
    const w = await open();
    const from = field(w, 'Customers', 'ID'), to = field(w, 'Orders', 'CustomerID');
    mouse(from, 'mousedown');
    to.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 60, clientY: 60 }));
    expect(to.classList.contains('rel-drop')).toBe(true);
    field(w, 'Orders', '*').dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 61, clientY: 61 }));
    expect(to.classList.contains('rel-drop')).toBe(false);
    expect(field(w, 'Orders', '*').classList.contains('rel-drop')).toBe(false);
    to.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 62, clientY: 62 }));
    mouse(to, 'mouseup');
    expect(to.classList.contains('rel-drop')).toBe(false);
    await press('Cancel');
  });

  it('stays open when saving fails, and the user can fix it and go on', async () => {
    const real = api.save.bind(api);
    let fail = true;
    api.save = async (r, o) => { if (fail) throw new Error('3200|Cannot do that.'); return real(r, o); };
    const w = await open();
    dragField(field(w, 'Customers', 'ID'), field(w, 'Orders', 'CustomerID'));
    await press('Create');
    await press('OK', /Cannot do that/);
    await vi.waitFor(() => expect(document.querySelector('.dlg98-overlay')?.textContent).toContain('Edit Relationships'));
    fail = false;
    await press('Create');
    await vi.waitFor(() => expect(api.saved).toHaveLength(1));
    await vi.waitFor(() => expect(dialogCount()).toBe(0));
    expect(errors).toEqual([]);
  });
});
