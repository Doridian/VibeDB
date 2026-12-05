// @vitest-environment jsdom
// Form Design polish: Expression Builder, Query Builder, colour dialog, Tab Control pages, Tab Order, close prompts,
// subforms, context menus.
import { beforeEach, expect, it, vi } from 'vitest';
import { newForm, parseForm, serializeForm, type FormControl } from '../src/forms/formModel';
import { openFormDesign, type FormDesign, type FormDesignApi, type FormDesignOptions } from '../src/forms/design/formDesign';
import { FormDesigns } from '../src/forms/design/formShell';
import { addControl, assignPages, autoTabOrder, changeType, guessLinks, insertPage, deletePage, setPageOrder, setTabOrder, tabOrderList, tabPages } from '../src/forms/design/designOps';
import { buildTree, pasteInto } from '../src/shell/expressionBuilder';
import { moveEntry } from '../src/forms/design/orderDialog';

let host: HTMLElement;
let store: Map<string, string>;
let errors: unknown[];
let builderCalls: string[];

const FIELDS: Record<string, { name: string; type?: 'autonumber' | 'text' }[]> = {
  Customers: [{ name: 'CustomerID', type: 'autonumber' }, { name: 'City', type: 'text' }],
  Orders: [{ name: 'OrderID', type: 'autonumber' }, { name: 'CustomerID', type: 'text' }],
};
const api = (): FormDesignApi => ({
  sources: async () => [{ name: 'Customers', kind: 'table' }, { name: 'Orders', kind: 'table' }, { name: 'qryBig', kind: 'query' }],
  fields: async s => FIELDS[s] ?? [],
  load: async n => store.get(n) ?? null,
  save: async (n, json) => { store.set(n, json); },
  formNames: async () => [...store.keys()],
  relationships: async () => [['Customers', 'CustomerID', 'Orders', 'CustomerID']],
});
const open = (name: string | null, extra: Partial<FormDesignOptions> = {}) => openFormDesign({
  mdiHost: host, api: api(), name, offset: 0, onSaved: () => {}, onError: e => errors.push(e),
  queryBuilder: async sql => { builderCalls.push(sql); return 'SELECT City FROM Customers;'; }, ...extra,
});

beforeEach(() => {
  host = document.createElement('div');
  document.body.replaceChildren(host);
  store = new Map();
  errors = [];
  builderCalls = [];
});

const overlays = () => [...document.querySelectorAll('.dlg98-overlay')];
async function press(label: string): Promise<void> {
  await vi.waitFor(() => {
    const o = overlays().pop();
    if (!o) throw new Error('no dialog');
    const b = [...o.querySelectorAll('button')].find(x => x.textContent === label);
    if (!b) throw new Error(`no ${label}`);
    b.click();
  });
}
const sheetRow = (name: string) => document.querySelector<HTMLElement>(`.fd-sheet .fd-prop[data-prop="${name}"]`)!;
const buildBtn = (name: string) => sheetRow(name).querySelector<HTMLButtonElement>('.fd-prop-build')!;
type Sheeted = { sheet: { refresh(force?: boolean): void } };
const ctl = (d: FormDesign, name: string) => d.def.controls.find(c => c.name === name)!;

async function withControl(type: Parameters<FormDesign['def']['controls']['push']>[0]['type'] = 'TextBox'): Promise<{ d: FormDesign; c: FormControl }> {
  const d = await open(null);
  const v = d as unknown as { createControl(t: string, k: string, r: object): FormControl };
  const c = v.createControl(type, 'detail', { left: 1500, top: 300, width: 1500, height: 240 });
  d.win.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'F4', bubbles: true }));
  return { d, c };
}

it('Expression Builder: tree, pasting, placeholders and the dialog behind ControlSource', async () => {
  const tree = buildTree({ form: { name: 'Form1', controls: ['City'] }, sources: async () => [{ name: 'Customers', kind: 'table' }], fields: async () => ['City'] });
  expect(tree.map(f => f.label)).toEqual(['Form1', 'Tables', 'Queries', 'Functions', 'Constants', 'Operators']);
  const cats = tree[3].folders![0].folders!.map(f => f.label);
  expect(cats).toEqual(expect.arrayContaining(['Date/Time', 'Text', 'Math', 'Conversion', 'Program Flow', 'Domain Aggregate']));
  expect(tree[3].folders![0].folders!.find(f => f.label === 'Program Flow')!.items!.map(i => i.label)).toEqual(['IIf', 'Nz', 'Choose', 'Switch']);

  const box = { value: '=', selectionStart: 1, selectionEnd: 1, setSelectionRange(a: number, b: number) { this.selectionStart = a; this.selectionEnd = b; } };
  pasteInto(box, 'Left(«string», «length»)');
  expect(box.value).toBe('=Left(«string», «length»)');
  expect(box.value.slice(box.selectionStart, box.selectionEnd)).toBe('«string»');

  const { d, c } = await withControl();
  buildBtn('ControlSource').click();
  await vi.waitFor(() => expect(document.querySelector('.eb98')).not.toBeNull());
  expect((document.querySelector('.eb98-box') as HTMLTextAreaElement).value).toBe('=');
  // open the form folder and double-click the control
  (document.querySelector('.eb98-row[data-folder="Form1"]') as HTMLElement).click();
  await vi.waitFor(() => expect(document.querySelector('.eb98-row[data-item="Text0"]')).not.toBeNull());
  document.querySelector('.eb98-row[data-item="Text0"]')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  expect((document.querySelector('.eb98-box') as HTMLTextAreaElement).value).toBe('=[Text0]');
  // an operator button
  (document.querySelector('.eb98-op[title="&"]') as HTMLButtonElement).click();
  expect((document.querySelector('.eb98-box') as HTMLTextAreaElement).value).toBe('=[Text0] & ');
  await press('OK');
  await vi.waitFor(() => expect(c.props['ControlSource']).toBe('=[Text0] &'));
  // DefaultValue and ValidationRule have it too
  expect(buildBtn('DefaultValue')).not.toBeNull();
  expect(buildBtn('ValidationRule')).not.toBeNull();
  expect(d.dirty).toBe(true);
});

it('Query Builder: ... on RecordSource hands the SQL to the builder and stores what it returns', async () => {
  const d = await open(null);
  d.win.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'F4', bubbles: true }));
  buildBtn('RecordSource').click();
  await vi.waitFor(() => expect(d.def.props.RecordSource).toBe('SELECT City FROM Customers;'));
  expect(builderCalls).toEqual(['']);
  // a table name becomes a starting SELECT
  d.def.props.RecordSource = 'Customers';
  (d as unknown as Sheeted).sheet.refresh(true);
  buildBtn('RecordSource').click();
  await vi.waitFor(() => expect(builderCalls).toHaveLength(2));
  expect(builderCalls[1]).toBe('SELECT [Customers].* FROM [Customers];');
  // a saved query offers to open it
  const opened: string[] = [];
  d.win.el.remove();
  d.dispose();
  const d2 = await open(null, { openQuery: n => opened.push(n) });
  d2.def.props.RecordSource = 'qryBig';
  d2.win.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'F4', bubbles: true }));
  (d2 as unknown as Sheeted).sheet.refresh(true);
  buildBtn('RecordSource').click();
  await press('Yes');
  await vi.waitFor(() => expect(opened).toEqual(['qryBig']));
});

it('colour dialog behind BackColor and a swatch next to the number', async () => {
  const { d, c } = await withControl();
  expect(sheetRow('BackColor').querySelector('.fd-prop-swatch')).not.toBeNull();
  buildBtn('BackColor').click();
  await vi.waitFor(() => expect(document.querySelector('.pw98-swatch')).not.toBeNull());
  (document.querySelector('.pw98-swatch') as HTMLElement).click();
  await press('OK');
  await vi.waitFor(() => expect(typeof c.props['BackColor']).toBe('number'));
  expect(d.dirty).toBe(true);
  // sections have it as well
  (document.querySelector('.fd-bar[data-section="detail"]') as HTMLElement).dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  expect(buildBtn('BackColor')).not.toBeNull();
});

it('Tab Control pages: children, switching, moving, insert / delete / order', async () => {
  const f = newForm();
  const [tab] = addControl(f, 'TabControl', 'detail', { left: 600, top: 300, width: 4000, height: 2400 });
  const p1 = insertPage(f, tab.id), p2 = insertPage(f, tab.id);
  const [t1] = addControl(f, 'TextBox', 'detail', { left: 1200, top: 900, width: 1200, height: 240 });
  const [t2] = addControl(f, 'TextBox', 'detail', { left: 6000, top: 900, width: 1200, height: 240 });
  const active = new Map([[tab.id, p2.id]]);
  assignPages(f, [t1.id, t2.id], active);
  expect(t1.parentId).toBe(p2.id);
  expect(t2.parentId).toBeNull();
  expect(tabPages(f, tab.id).map(p => p.id)).toEqual([p1.id, p2.id]);
  setPageOrder(f, tab.id, [p2.id, p1.id]);
  expect(tabPages(f, tab.id).map(p => p.id)).toEqual([p2.id, p1.id]);
  deletePage(f, p2.id);
  expect(f.controls.some(c => c.id === t1.id)).toBe(false);
  expect(tabPages(f, tab.id).map(p => p.props['PageIndex'])).toEqual([0]);

  // in the window: drawing onto the shown page, clicking tabs, moving the tab control
  const d = await open(null);
  const v = d as unknown as { createControl(t: string, k: string, r: object): FormControl };
  const t = v.createControl('TabControl', 'detail', { left: 600, top: 300, width: 4000, height: 2400 });
  const pages = tabPages(d.def, t.id);
  expect(pages).toHaveLength(2);
  const a = v.createControl('TextBox', 'detail', { left: 1200, top: 900, width: 1200, height: 240 });
  expect(a.parentId).toBe(pages[0].id);
  const tabEls = () => [...d.win.body.querySelectorAll<HTMLElement>('.fd-tab')];
  tabEls()[1].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
  expect(d.win.body.querySelector(`.fd-ctl[data-id="${a.id}"]`)).toBeNull();   // page 2 shown: the text box is hidden
  const b = v.createControl('TextBox', 'detail', { left: 1200, top: 1500, width: 1200, height: 240 });
  expect(b.parentId).toBe(pages[1].id);
  tabEls()[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
  expect(d.win.body.querySelector(`.fd-ctl[data-id="${a.id}"]`)).not.toBeNull();
  expect(d.win.body.querySelector(`.fd-ctl[data-id="${b.id}"]`)).toBeNull();
  // select the tab control and move it with the arrow keys: children follow
  d.select([t.id]);
  const [la, lb] = [a.left, b.left];
  d.win.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  expect(a.left).toBe(la + 60);
  expect(b.left).toBe(lb + 60);
  // context menu: Insert Page
  d.select([t.id]);
  const items = d.contextItems();
  expect(items.map(i => ('label' in i ? i.label : ''))).toEqual(expect.arrayContaining(['&Insert Page', '&Delete Page', 'Page &Order...', 'Ta&b Order...']));
  (items.find(i => 'label' in i && i.label === '&Insert Page') as { action(): void }).action();
  expect(tabPages(d.def, t.id)).toHaveLength(3);
  (d.contextItems().find(i => 'label' in i && i.label === '&Delete Page') as { action(): void }).action();
  expect(tabPages(d.def, t.id)).toHaveLength(2);
});

it('Tab Order: model, Auto Order, dragging rows and the dialog', async () => {
  const f = newForm();
  const [c] = addControl(f, 'TextBox', 'detail', { left: 3000, top: 900, width: 1200, height: 240 }, { noLabel: true });
  const [a] = addControl(f, 'TextBox', 'detail', { left: 600, top: 300, width: 1200, height: 240 }, { noLabel: true });
  const [b] = addControl(f, 'TextBox', 'detail', { left: 3000, top: 300, width: 1200, height: 240 }, { noLabel: true });
  expect(tabOrderList(f, 'detail').map(x => x.id)).toEqual([c.id, a.id, b.id]);
  expect(autoTabOrder(f, 'detail')).toEqual([a.id, b.id, c.id]);
  setTabOrder(f, autoTabOrder(f, 'detail'));
  expect(tabOrderList(f, 'detail').map(x => x.id)).toEqual([a.id, b.id, c.id]);
  expect(c.props['TabIndex']).toBe(2);
  expect(moveEntry([1, 2, 3], 0, 2)).toEqual([2, 3, 1]);

  const d = await open(null);
  const v = d as unknown as { createControl(t: string, k: string, r: object): FormControl };
  const x = v.createControl('TextBox', 'detail', { left: 3000, top: 900, width: 1200, height: 240 });
  const y = v.createControl('TextBox', 'detail', { left: 600, top: 300, width: 1200, height: 240 });
  void d.tabOrder();
  await vi.waitFor(() => expect(document.querySelector('.od98')).not.toBeNull());
  expect([...document.querySelectorAll('.od98-row[data-id]')].map(r => (r as HTMLElement).dataset.id)).toEqual([x.id, y.id]);
  await press('Auto Order');
  await vi.waitFor(() => expect((document.querySelector('.od98-row[data-id]') as HTMLElement).dataset.id).toBe(y.id));
  await press('OK');
  await vi.waitFor(() => expect(y.props['TabIndex']).toBe(0));
  expect(x.props['TabIndex']).toBe(1);

  // dragging a row: mousedown on the first, move over the second
  void d.tabOrder();
  await vi.waitFor(() => expect(document.querySelector('.od98')).not.toBeNull());
  const rows = () => [...document.querySelectorAll<HTMLElement>('.od98-row[data-id]')];
  rows()[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
  rows()[1].dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
  document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  await press('OK');
  await vi.waitFor(() => expect(x.props['TabIndex']).toBe(0));
  expect(y.props['TabIndex']).toBe(1);
});

it('closing the database asks about form designs with unsaved changes', async () => {
  const designs = new FormDesigns({
    mdiHost: host, workspace: { openFormModule: async () => {}, formModuleCode: () => null, formModuleSaved: () => {}, renameFormModule: () => {}, closeFormModule: () => {} } as never,
    vdb: () => ({ getObject: async (_k: string, n: string) => (store.has(n) ? { data: store.get(n) } : null), saveObject: async (_k: string, n: string, j: string) => { store.set(n, j); }, objects: async () => [...store.keys()].map(name => ({ name })) }) as never,
    schema: () => ({ get: async () => null }) as never,
    queries: () => ({ sources: async () => [], fields: async () => [], }) as never,
    offset: () => 0, formView: () => null, formsChanged: () => {}, queryBuilder: async () => null, openQuery: () => {}, showError: e => errors.push(e),
  });
  store.set('F', serializeForm(newForm()));
  const d = (await designs.design('F'))!;
  expect(await designs.confirmClose()).toBe(true);
  (d as unknown as { createControl(t: string, k: string, r: object): FormControl }).createControl('TextBox', 'detail', { left: 600, top: 300, width: 1200, height: 240 });
  expect(d.dirty).toBe(true);
  let p = designs.confirmClose();
  await press('Cancel');
  expect(await p).toBe(false);
  p = designs.confirmClose();
  await press('Yes');
  expect(await p).toBe(true);
  expect(parseForm(store.get('F')!).controls.length).toBeGreaterThan(0);
  expect(d.dirty).toBe(false);
  (d as unknown as { createControl(t: string, k: string, r: object): FormControl }).createControl('TextBox', 'detail', { left: 600, top: 900, width: 1200, height: 240 });
  p = designs.confirmClose();
  await press('No');
  expect(await p).toBe(true);
  expect(errors).toEqual([]);
});

it('Subform: guessed link fields, drop from the Database Window, shown in design', async () => {
  expect(guessLinks(
    { source: 'Customers', fields: [{ name: 'CustomerID', type: 'autonumber' }, { name: 'City' }] },
    { source: 'Orders', fields: [{ name: 'OrderID' }, { name: 'CustomerID' }] }, [])).toEqual({ master: 'CustomerID', child: 'CustomerID' });
  expect(guessLinks({ source: 'A', fields: [{ name: 'X' }] }, { source: 'B', fields: [{ name: 'Y' }] }, [['A', 'X', 'B', 'Y']])).toEqual({ master: 'X', child: 'Y' });

  store.set('Orders subform', serializeForm({ ...newForm(), props: { ...newForm().props, RecordSource: 'Orders' } }));
  const form = newForm();
  form.props.RecordSource = 'Customers';
  store.set('Customers', serializeForm(form));
  const d = await open('Customers');
  const sec = d.win.body.querySelector('.fd-section[data-section="detail"]')!;
  sec.dispatchEvent(new CustomEvent('vdb-drop', { bubbles: true, detail: { category: 'form', name: 'Orders subform', clientX: 120, clientY: 60 } }));
  await vi.waitFor(() => expect(d.def.controls.find(c => c.type === 'Subform')?.props['SourceObject']).toBe('Form.Orders subform'));
  const sub = d.def.controls.find(c => c.type === 'Subform')!;
  expect(sub.props['LinkMasterFields']).toBe('CustomerID');
  expect(sub.props['LinkChildFields']).toBe('CustomerID');
  expect(d.win.body.querySelector(`.fd-ctl[data-id="${sub.id}"]`)!.textContent).toContain('Orders subform');
  // typing SourceObject into the sheet guesses the links too
  const s2 = d.def.controls.find(c => c.type === 'Subform')!;
  s2.props['LinkMasterFields'] = '';
  s2.props['LinkChildFields'] = '';
  d.select([s2.id]);
  d.win.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'F4', bubbles: true }));
  const input = sheetRow('SourceObject').querySelector('input')!;
  input.value = 'Form.Orders subform';
  input.dispatchEvent(new Event('change'));
  await vi.waitFor(() => expect(s2.props['LinkChildFields']).toBe('CustomerID'));
  expect(errors).toEqual([]);
});

it('context menus: items for a control, a section and the form; Change To', async () => {
  const { d, c } = await withControl();
  const labels = (items: ReturnType<FormDesign['contextItems']>) => items.map(i => ('label' in i ? i.label : '-'));
  const ls = labels(d.contextItems());
  expect(ls).toEqual(expect.arrayContaining(['&Build Event...', 'Cu&t', '&Copy', '&Paste', '&Align', '&Size', 'Change &To', '&Fill/Back Color...', 'S&pecial Effect', 'Ta&b Order...', 'P&roperties']));
  const sub = (name: string) => (d.contextItems().find(i => 'label' in i && i.label === name) as { submenu: { label: string; action(): void }[] }).submenu;
  expect(sub('Change &To').map(i => i.label)).toEqual(['Label', 'Combo Box', 'List Box']);
  sub('Change &To').find(i => i.label === 'Combo Box')!.action();
  expect(c.type).toBe('ComboBox');
  sub('S&pecial Effect').find(i => i.label === 'Raised')!.action();
  await vi.waitFor(() => expect(c.props['SpecialEffect']).toBe('raised'));
  changeType(d.def, [c.id], 'Label');
  expect(c.type).toBe('Label');
  // the section and the form
  (document.querySelector('.fd-bar[data-section="detail"]') as HTMLElement).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  expect(document.querySelector('.popup98, .menu98, [role="menu"]')).not.toBeNull();
  expect(labels(d.contextItems())).toEqual(expect.arrayContaining(['&Fill/Back Color...', 'Ta&b Order...']));
  d.select([]);
  (d as unknown as { selectForm(): void }).selectForm();
  expect(labels(d.contextItems())).toEqual(expect.arrayContaining(['&Paste', 'P&roperties']));
});
