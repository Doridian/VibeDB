// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openQueryDesign, type QueryDesign } from '../src/query/design/queryDesign';
import type { Relationship } from '../src/schema/relationshipTypes';
import type { DesignData } from '../src/query/design/designModel';
import { FakeQueryApi } from './support/fakeQueryApi';

let host: HTMLElement;
let api: FakeQueryApi;
let errors: unknown[];
let runs: { sql: string; name: string | null }[];
let saved: string[];
let rels: Relationship[];

const rel = (over: Partial<Relationship> = {}): Relationship => ({
  name: 'CustomersOrders', table: 'Customers', foreignTable: 'Orders', fields: [{ field: 'ID', foreignField: 'CustomerID' }],
  enforce: true, cascadeUpdate: false, cascadeDelete: false, joinType: 1, ...over,
});

const open = (name: string | null = null): Promise<QueryDesign> => openQueryDesign({
  mdiHost: host, api, name, offset: 0,
  relationships: async () => rels,
  run: async (sql, n) => { runs.push({ sql, name: n }); },
  onSaved: n => saved.push(n),
  onError: e => errors.push(e),
});

beforeEach(() => {
  host = document.createElement('div');
  document.body.replaceChildren(host);
  api = new FakeQueryApi();
  api.sourceList = [{ name: 'Customers', kind: 'table' }, { name: 'Orders', kind: 'table' }, { name: 'Big Orders', kind: 'query' }];
  api.fieldMap = {
    Customers: [{ name: 'ID', primaryKey: true }, { name: 'Name' }, { name: 'City' }],
    Orders: [{ name: 'ID', primaryKey: true }, { name: 'CustomerID' }, { name: 'Total' }],
  };
  errors = []; runs = []; saved = []; rels = [];
});

const overlays = () => [...document.querySelectorAll('.dlg98-overlay')];
const dialogCount = () => overlays().length;

/** Presses the button named `label` of the dialog that is (or soon will be) open. */
async function press(label: string, text?: RegExp): Promise<void> {
  await vi.waitFor(() => {
    const overlay = overlays().pop();
    if (!overlay) throw new Error('no dialog');
    if (text && !text.test(overlay.textContent ?? '')) throw new Error(`dialog says: ${overlay.textContent}`);
    const b = [...overlay.querySelectorAll('button')].find(x => x.textContent === label);
    if (!b) throw new Error(`no ${label} button`);
    b.click();
  });
}
const settle = () => new Promise<void>(r => setTimeout(r, 0));

const tool = (w: QueryDesign, title: string) => w.win.body.querySelector<HTMLButtonElement>(`button[title="${title}"]`)!;
const menu = async (w: QueryDesign, title: string, item: string) => {
  tool(w, title).click();
  await vi.waitFor(() => {
    const el = [...document.querySelectorAll<HTMLElement>('.menu98-item')].find(e => e.textContent?.includes(item));
    if (!el) throw new Error(`no menu item ${item}`);
    el.click();
  });
};
const field = (w: QueryDesign, table: string, name: string) =>
  w.win.body.querySelector<HTMLElement>(`.rel-list[data-table="${table}"] .rel-field[data-field="${name}"]`)!;
const cell = (w: QueryDesign, row: string, col: number) => w.win.body.querySelector<HTMLElement>(`[data-cell="${row}:${col}"]`)!;
const mouse = (el: Element, type: string) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX: 5, clientY: 5 }));
const drag = (from: Element, to: Element) => { mouse(from, 'mousedown'); mouse(to, 'mouseup'); };
const typeInto = (el: HTMLElement, value: string) => {
  const input = el.querySelector('input')!;
  input.value = value;
  input.dispatchEvent(new Event('change', { bubbles: true }));
};
const colFields = (w: QueryDesign) => [...w.win.body.querySelectorAll('[data-cell^="field:"] input.cb98-input')].map(i => (i as HTMLInputElement).value).filter(Boolean);
const title = () => host.querySelector('.title-bar-text')?.textContent;
const sqlBox = (w: QueryDesign) => w.win.body.querySelector<HTMLTextAreaElement>('.qd-sql')!;

/** Opens a new query and adds the given tables through Show Table. */
async function newQueryWith(...tables: string[]): Promise<QueryDesign> {
  const w = await open();
  await vi.waitFor(() => expect(dialogCount()).toBe(1));
  for (const t of tables) {
    const opt = [...overlays()[0].querySelectorAll<HTMLOptionElement>('option')].find(o => o.value === t)!;
    opt.selected = true;
    await press('Add');
    opt.selected = false;
    await vi.waitFor(() => expect(w.win.body.querySelector(`.rel-list[data-table="${t}"]`)).toBeTruthy());
  }
  await press('Close');
  return w;
}

describe('a new query', () => {
  it('opens Show Table by itself, titled Query1 : Select Query, and lists tables and queries on its tabs', async () => {
    const w = await open();
    await vi.waitFor(() => expect(dialogCount()).toBe(1));
    expect(title()).toBe('Query1 : Select Query');
    const options = () => [...overlays()[0].querySelectorAll('option')].map(o => o.textContent);
    expect(options()).toEqual(['Customers', 'Orders']);
    overlays()[0].querySelector<HTMLElement>('[data-tab=Queries]')!.click();
    expect(options()).toEqual(['Big Orders']);
    overlays()[0].querySelector<HTMLElement>('[data-tab=Both]')!.click();
    expect(options()).toEqual(['Customers', 'Orders', 'Big Orders']);
    await press('Close');
    expect(w.dirty).toBe(false);
  });

  it('picks the next free name', async () => {
    api.queries.set('Query1', { name: 'Query1', sql: 'SELECT 1;' });
    await open();
    await vi.waitFor(() => expect(title()).toBe('Query2 : Select Query'));
  });

  it('adds field lists with a * row, bold keys, and joins them from a relationship', async () => {
    rels = [rel({ joinType: 2 })];
    const w = await newQueryWith('Customers', 'Orders');
    const rows = [...w.win.body.querySelectorAll('.rel-list[data-table=Orders] .rel-field')].map(r => r.textContent);
    expect(rows).toEqual(['*', 'ID', 'CustomerID', 'Total']);
    expect(field(w, 'Orders', 'ID').classList.contains('rel-key')).toBe(true);
    expect(w.win.body.querySelectorAll('.rel-link')).toHaveLength(1);
    expect(w.win.body.querySelector('.rel-link')!.getAttribute('data-type')).toBe('2');
    expect(w.win.body.querySelectorAll('.qd-arrow')).toHaveLength(1);
    expect(w.dirty).toBe(true);
  });

  it('adds a second copy of a table as Customers_1', async () => {
    const w = await newQueryWith('Customers', 'Customers');
    expect(w.win.body.querySelector('.rel-list[data-table=Customers_1]')).toBeTruthy();
  });
});

describe('building a query', () => {
  it('drag fields into the grid, type criteria, and Run hands the SQL to the shell', async () => {
    rels = [rel()];
    const w = await newQueryWith('Customers', 'Orders');
    drag(field(w, 'Customers', 'Name'), cell(w, 'field', 0));
    drag(field(w, 'Orders', 'Total'), cell(w, 'field', 1));
    expect(colFields(w)).toEqual(['Name', 'Total']);
    expect(cell(w, 'table', 0).querySelector('input')!.value).toBe('Customers');
    typeInto(cell(w, 'criteria0', 1), '>100');
    typeInto(cell(w, 'criteria1', 0), 'Like "A*"');
    typeInto(cell(w, 'sort', 1), 'Descending');
    tool(w, 'Run').click();
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0].sql).toBe('SELECT Customers.Name, Orders.Total\nFROM Customers INNER JOIN Orders ON Customers.ID = Orders.CustomerID\n'
      + 'WHERE Orders.Total > 100 OR Customers.Name Like "A*"\nORDER BY Orders.Total DESC;');
    expect(runs[0].name).toBeNull();
  });

  it('double-clicking a field appends it; a * adds Table.*; dropping on a column inserts there', async () => {
    const w = await newQueryWith('Customers');
    field(w, 'Customers', 'ID').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    field(w, 'Customers', '*').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    drag(field(w, 'Customers', 'City'), cell(w, 'field', 0));
    expect(colFields(w)).toEqual(['City', 'ID', '*']);
    tool(w, 'Run').click();
    await vi.waitFor(() => expect(runs[0].sql).toBe('SELECT Customers.City, Customers.ID, Customers.*\nFROM Customers;'));
  });

  it('the Field cell accepts a bare field name and an expression, and offers Table.Field choices', async () => {
    const w = await newQueryWith('Customers', 'Orders');
    typeInto(cell(w, 'field', 0), 'Name');
    typeInto(cell(w, 'field', 1), 'Tax: Orders.Total * 0.2');
    expect(cell(w, 'table', 0).querySelector('input')!.value).toBe('Customers');
    expect(cell(w, 'table', 1).querySelector('input')!.value).toBe('');
    tool(w, 'Run').click();
    await vi.waitFor(() => expect(runs[0].sql).toContain('SELECT Customers.Name, Orders.Total * 0.2 AS Tax'));
    cell(w, 'field', 2).querySelector<HTMLElement>('.cb98-arrow')!.click();
    const items = [...document.querySelectorAll('.cb98-item')].map(i => i.textContent);
    expect(items).toContain('Orders.CustomerID');
    expect(items).toContain('Customers.*');
  });

  it('a field dragged onto another list makes a join, which can be edited by double-clicking and deleted with Del', async () => {
    const w = await newQueryWith('Customers', 'Orders');
    drag(field(w, 'Customers', 'ID'), field(w, 'Orders', 'CustomerID'));
    expect(w.win.body.querySelectorAll('.rel-link')).toHaveLength(1);
    drag(field(w, 'Customers', 'City'), field(w, 'Customers', 'Name'));
    expect(w.win.body.querySelectorAll('.rel-link')).toHaveLength(1);

    w.win.body.querySelector('.rel-line-hit')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await vi.waitFor(() => expect(overlays().pop()?.textContent).toMatch(/Join Properties/));
    overlays().pop()!.querySelectorAll<HTMLInputElement>('input[type=radio]')[2].click();
    await press('OK');
    expect(w.win.body.querySelector('.rel-link')!.getAttribute('data-type')).toBe('3');

    drag(field(w, 'Customers', 'ID'), cell(w, 'field', 0));
    tool(w, 'Run').click();
    await vi.waitFor(() => expect(runs[0].sql).toContain('Customers RIGHT JOIN Orders ON Customers.ID = Orders.CustomerID'));

    mouse(w.win.body.querySelector('.rel-line-hit')!, 'mousedown');
    w.win.body.querySelector('.qd-canvas')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    expect(w.win.body.querySelectorAll('.rel-link')).toHaveLength(0);
  });

  it('Del on a selected list removes it and its columns', async () => {
    const w = await newQueryWith('Customers', 'Orders');
    drag(field(w, 'Orders', 'Total'), cell(w, 'field', 0));
    mouse(w.win.body.querySelector('.rel-list[data-table=Orders] .rel-list-title')!, 'mousedown');
    mouse(document.body, 'mouseup');
    w.win.body.querySelector('.qd-canvas')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    expect(w.win.body.querySelector('.rel-list[data-table=Orders]')).toBeNull();
    expect(colFields(w)).toEqual([]);
  });

  it('column selectors select, insert and delete columns', async () => {
    const w = await newQueryWith('Customers');
    for (const f of ['ID', 'Name', 'City']) field(w, 'Customers', f).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    mouse(w.win.body.querySelector('.qd-colhead[data-col="1"]')!, 'mousedown');
    expect(w.win.body.querySelector('.qd-colhead[data-col="1"]')!.classList.contains('qd-colsel')).toBe(true);
    w.win.body.querySelector('.qd-grid-wrap')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    expect(colFields(w)).toEqual(['ID', 'City']);
    mouse(w.win.body.querySelector('.qd-colhead[data-col="1"]')!, 'mousedown');
    w.win.body.querySelector('.qd-grid-wrap')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Insert', bubbles: true }));
    expect(colFields(w)).toEqual(['ID', 'City']);
    expect(cell(w, 'field', 1).querySelector('input')!.value).toBe('');
    expect(cell(w, 'field', 2).querySelector('input')!.value).toBe('City');
  });

  it('Totals adds the Total row and groups; Top Values and Properties go into the SQL', async () => {
    const w = await newQueryWith('Customers', 'Orders');
    drag(field(w, 'Customers', 'City'), cell(w, 'field', 0));
    drag(field(w, 'Orders', 'Total'), cell(w, 'field', 1));
    expect(w.win.body.querySelector('[data-row=total]')).toBeNull();
    tool(w, 'Totals').click();
    await vi.waitFor(() => expect(w.win.body.querySelector('[data-row=total]')).toBeTruthy());
    expect(cell(w, 'total', 0).querySelector('input')!.value).toBe('Group By');
    typeInto(cell(w, 'total', 1), 'Sum');
    typeInto(w.win.body.querySelector<HTMLElement>('.qd-top')!, '5');
    tool(w, 'Properties').click();
    await vi.waitFor(() => expect(overlays().pop()?.textContent).toMatch(/Unique Values/));
    overlays().pop()!.querySelector<HTMLInputElement>('#qd-unique')!.click();
    await press('OK');
    tool(w, 'Run').click();
    await vi.waitFor(() => expect(runs[0].sql).toBe('SELECT DISTINCT TOP 5 Customers.City, Sum(Orders.Total) AS SumOfTotal\nFROM Customers, Orders\nGROUP BY Customers.City;'));
  });

  it('Query Type: Update shows Update To; Make-Table asks for the table name', async () => {
    const w = await newQueryWith('Orders');
    drag(field(w, 'Orders', 'Total'), cell(w, 'field', 0));
    await menu(w, 'Query Type', 'Update Query');
    await vi.waitFor(() => expect(title()).toBe('Query1 : Update Query'));
    typeInto(cell(w, 'updateTo', 0), 'Orders.Total * 2');
    tool(w, 'Run').click();
    await vi.waitFor(() => expect(runs[0].sql).toBe('UPDATE Orders\nSET Orders.Total = Orders.Total * 2;'));

    await menu(w, 'Query Type', 'Make-Table');
    await vi.waitFor(() => expect(overlays().pop()?.textContent).toMatch(/Table Name/));
    overlays().pop()!.querySelector<HTMLInputElement>('input')!.value = 'Totals Copy';
    overlays().pop()!.querySelector('input')!.dispatchEvent(new Event('change'));
    await press('OK');
    await vi.waitFor(() => expect(title()).toBe('Query1 : Make-Table Query'));
    tool(w, 'Run').click();
    await vi.waitFor(() => expect(runs[1].sql).toBe('SELECT Orders.Total\nINTO [Totals Copy]\nFROM Orders;'));
  });

  it('Make-Table cancelled leaves the type alone', async () => {
    const w = await newQueryWith('Orders');
    await menu(w, 'Query Type', 'Make-Table');
    await press('Cancel');
    await settle();
    expect(title()).toBe('Query1 : Select Query');
  });

  it('Run with no fields says so instead of running', async () => {
    const w = await newQueryWith('Orders');
    tool(w, 'Run').click();
    await press('OK', /at least one field/);
    expect(runs).toEqual([]);
  });

  it('Datasheet View runs too', async () => {
    const w = await newQueryWith('Orders');
    field(w, 'Orders', '*').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await menu(w, 'View', 'Datasheet View');
    await vi.waitFor(() => expect(runs).toHaveLength(1));
  });
});

describe('SQL view', () => {
  it('shows the SQL, and switching back reads edits into the grid', async () => {
    const w = await newQueryWith('Customers');
    field(w, 'Customers', 'Name').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await menu(w, 'View', 'SQL View');
    expect(sqlBox(w).value).toBe('SELECT Customers.Name\nFROM Customers;');
    sqlBox(w).value = 'SELECT Customers.City FROM Customers WHERE Customers.Name = "x";';
    sqlBox(w).dispatchEvent(new Event('input'));
    await menu(w, 'View', 'Design View');
    await vi.waitFor(() => expect(colFields(w)).toEqual(['City', 'Name']));
    expect(cell(w, 'criteria0', 1).querySelector('input')!.value).toBe('"x"');
    expect(w.win.body.querySelector('.rel-list[data-table=Customers]')).toBeTruthy();
  });

  it('Run in SQL view runs the text as it is', async () => {
    const w = await newQueryWith('Customers');
    await menu(w, 'View', 'SQL View');
    sqlBox(w).value = 'SELECT 1 AS One;';
    sqlBox(w).dispatchEvent(new Event('input'));
    tool(w, 'Run').click();
    await vi.waitFor(() => expect(runs).toEqual([{ sql: 'SELECT 1 AS One;', name: null }]));
  });

  it('SQL the grid cannot show stays in SQL view with a message', async () => {
    const w = await newQueryWith('Customers');
    await menu(w, 'View', 'SQL View');
    sqlBox(w).value = 'SELECT ID FROM Customers UNION SELECT ID FROM Orders;';
    sqlBox(w).dispatchEvent(new Event('input'));
    await menu(w, 'View', 'Design View');
    await press('OK', /cannot be represented in Design view/);
    expect(sqlBox(w).style.display).not.toBe('none');
    expect(title()).toBe('Query1 : Select Query');
  });

  it('unchanged SQL goes back to the grid without being read again', async () => {
    const w = await newQueryWith('Customers');
    field(w, 'Customers', 'Name').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await menu(w, 'View', 'SQL View');
    await menu(w, 'View', 'Design View');
    expect(dialogCount()).toBe(0);
    expect(colFields(w)).toEqual(['Name']);
  });
});

describe('opening saved queries', () => {
  it('uses the saved design (positions, grid) when there is one', async () => {
    const design: DesignData = {
      kind: 'select', totals: false, unique: false, top: '', target: '', joins: [],
      tables: [{ source: 'Orders', alias: 'Orders', x: 40, y: 20, width: 150, height: 90 }],
      columns: [{ field: 'Total', table: 'Orders', total: 'Group By', sort: 'Ascending', show: true, criteria: ['>5'], updateTo: '', appendTo: '', crosstab: '' }],
    };
    api.queries.set('Big', { name: 'Big', sql: 'SELECT Orders.Total FROM Orders WHERE Orders.Total > 5 ORDER BY Orders.Total;', design });
    const w = await open('Big');
    expect(title()).toBe('Big : Select Query');
    expect(dialogCount()).toBe(0);
    expect(colFields(w)).toEqual(['Total']);
    expect(w.win.body.querySelector<HTMLElement>('.rel-list')!.style.left).toBe('40px');
    expect(w.dirty).toBe(false);
  });

  it('reads the SQL into the grid when there is no design, and sizes lists by their fields', async () => {
    api.queries.set('Q', { name: 'Q', sql: 'SELECT Customers.Name FROM Customers INNER JOIN Orders ON Customers.ID = Orders.CustomerID' });
    const w = await open('Q');
    expect(w.win.body.querySelectorAll('.rel-list')).toHaveLength(2);
    expect(w.win.body.querySelectorAll('.rel-link')).toHaveLength(1);
    expect(w.win.body.querySelector<HTMLElement>('.rel-list')!.style.height).not.toBe('0px');
  });

  it('opens in SQL view when the grid cannot show the query', async () => {
    api.queries.set('U', { name: 'U', sql: 'SELECT ID FROM Customers UNION SELECT ID FROM Orders;' });
    const w = await open('U');
    expect(sqlBox(w).style.display).not.toBe('none');
    expect(sqlBox(w).value).toContain('UNION');
    expect(title()).toBe('U : Select Query');
    await menu(w, 'View', 'Design View');
    await press('OK', /cannot be represented/);
  });

  it('a query that does not exist is an error', async () => {
    await expect(open('Nope')).rejects.toThrow(/does not exist/);
  });
});

describe('saving', () => {
  const withField = async () => {
    const w = await newQueryWith('Customers');
    field(w, 'Customers', 'Name').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    return w;
  };
  const name = async (value: string) => {
    await vi.waitFor(() => expect(overlays().pop()?.querySelector('.dlg98-input')).toBeTruthy());
    overlays().pop()!.querySelector<HTMLInputElement>('.dlg98-input')!.value = value;
    await press('OK');
  };

  it('asks for a name (Query1 proposed), checks the SQL, saves with the design, and renames the window', async () => {
    const w = await withField();
    tool(w, 'Save').click();
    await vi.waitFor(() => expect((overlays().pop()?.querySelector('.dlg98-input') as HTMLInputElement | null)?.value).toBe('Query1'));
    await name('My Names');
    await vi.waitFor(() => expect(saved).toEqual(['My Names']));
    expect(api.checked).toEqual(['SELECT Customers.Name\nFROM Customers;']);
    const s = api.saves[0];
    expect(s.q.name).toBe('My Names');
    expect(s.original).toBeUndefined();
    expect((s.q.design as DesignData).columns[0]).toMatchObject({ table: 'Customers', field: 'Name' });
    expect(title()).toBe('My Names : Select Query');
    expect(w.dirty).toBe(false);

    tool(w, 'Save').click();
    await vi.waitFor(() => expect(api.saves).toHaveLength(2));
    expect(api.saves[1].original).toBe('My Names');
    expect(dialogCount()).toBe(0);
  });

  it('re-asks while the name is taken, and cancel saves nothing', async () => {
    const w = await withField();
    tool(w, 'Save').click();
    await name('Orders');
    await press('OK', /already the name/);
    await vi.waitFor(() => expect(overlays().pop()?.querySelector('.dlg98-input')).toBeTruthy());
    await press('Cancel');
    await settle();
    expect(api.saves).toEqual([]);
    expect(w.dirty).toBe(true);
  });

  it('shows what check() found and does not save', async () => {
    api.problem = 'Syntax error in FROM clause.';
    const w = await withField();
    tool(w, 'Save').click();
    await name('X');
    await press('OK', /Syntax error in FROM/);
    expect(api.saves).toEqual([]);
    expect(w.dirty).toBe(true);
  });

  it('save() reports errors through onError and returns false', async () => {
    const w = await withField();
    api.save = async () => { throw new Error('3|boom'); };
    const p = w.save();
    await name('X');
    expect(await p).toBe(false);
    expect(errors).toHaveLength(1);
  });

  it('saves SQL view text, with a design only when the grid can show it', async () => {
    const w = await newQueryWith('Customers');
    await menu(w, 'View', 'SQL View');
    sqlBox(w).value = 'SELECT ID FROM Customers UNION SELECT ID FROM Orders;';
    sqlBox(w).dispatchEvent(new Event('input'));
    const p = w.save();
    await name('Both');
    expect(await p).toBe(true);
    expect(api.saves[0].q).toEqual({ name: 'Both', sql: 'SELECT ID FROM Customers UNION SELECT ID FROM Orders;', design: undefined });
  });

  it('a renamed save passes the original name', async () => {
    api.queries.set('Old', { name: 'Old', sql: 'SELECT Customers.Name FROM Customers;' });
    const w = await open('Old');
    drag(field(w, 'Customers', 'City'), cell(w, 'field', 1));
    expect(w.dirty).toBe(true);
    expect(await w.save()).toBe(true);
    expect(api.saves[0].original).toBe('Old');
    expect(api.saves[0].q.sql).toBe('SELECT Customers.Name, Customers.City\nFROM Customers;');
  });
});

describe('closing', () => {
  it('closes at once when nothing changed', async () => {
    api.queries.set('Q', { name: 'Q', sql: 'SELECT Customers.Name FROM Customers;' });
    const w = await open('Q');
    w.win.close();
    expect(host.querySelector('.mdi98')).toBeNull();
  });

  it('asks about changes: Cancel stays, No discards, Yes saves', async () => {
    api.queries.set('Q', { name: 'Q', sql: 'SELECT Customers.Name FROM Customers;' });
    const w = await open('Q');
    drag(field(w, 'Customers', 'City'), cell(w, 'field', 1));
    w.win.close();
    await press('Cancel', /save changes to the design of query 'Q'/);
    await settle();
    expect(host.querySelector('.mdi98')).not.toBeNull();

    w.win.close();
    await press('Yes');
    await vi.waitFor(() => expect(host.querySelector('.mdi98')).toBeNull());
    expect(api.saves).toHaveLength(1);

    const w2 = await open('Q');
    drag(field(w2, 'Customers', 'ID'), cell(w2, 'field', 2));
    w2.win.close();
    await press('No');
    await vi.waitFor(() => expect(host.querySelector('.mdi98')).toBeNull());
    expect(api.saves).toHaveLength(1);
  });

  it('a new unsaved query asks with the proposed name; Yes then Cancel of the name prompt keeps the window', async () => {
    const w = await newQueryWith('Customers');
    field(w, 'Customers', 'Name').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    w.win.close();
    await press('Yes', /query 'Query1'/);
    await vi.waitFor(() => expect(overlays().pop()?.querySelector('.dlg98-input')).toBeTruthy());
    await press('Cancel');
    await settle();
    expect(host.querySelector('.mdi98')).not.toBeNull();
  });
});
