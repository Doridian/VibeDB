// @vitest-environment jsdom
// The Form Design window: draw a text box, edit a property in the sheet, save, reopen; event procedures; undo.
import { beforeEach, expect, it, vi } from 'vitest';
import { EVENT_PROCEDURE, newForm, parseForm, serializeForm } from '../src/forms/formModel';
import { openFormDesign, type FormCodeLink, type FormDesign, type FormDesignApi } from '../src/forms/design/formDesign';
import { buildForm } from '../src/forms/design/designOps';

let host: HTMLElement;
let store: Map<string, string>;
let opened: { form: string; code: string; proc?: { name: string; params: string } }[];
let errors: unknown[];

const api = (): FormDesignApi => ({
  sources: async () => [{ name: 'Customers', kind: 'table' }],
  fields: async s => (s === 'Customers' ? [{ name: 'ID', type: 'autonumber' }, { name: 'City', type: 'text', size: 30 }, { name: 'Active', type: 'yesno' }] : []),
  load: async n => store.get(n) ?? null,
  save: async (n, json) => { store.set(n, json); },
  formNames: async () => [...store.keys()],
});
const code: FormCodeLink = { open: (form, c, proc) => { opened.push({ form, code: c, proc }); }, live: () => null, saved: () => {} };

const open = (name: string | null) => openFormDesign({ mdiHost: host, api: api(), name, offset: 0, code, onSaved: () => {}, onError: e => errors.push(e) });

beforeEach(() => {
  host = document.createElement('div');
  document.body.replaceChildren(host);
  store = new Map();
  opened = [];
  errors = [];
});

const overlays = () => [...document.querySelectorAll('.dlg98-overlay')];
async function answer(label: string, text?: string): Promise<void> {
  await vi.waitFor(() => {
    const o = overlays().pop();
    if (!o) throw new Error('no dialog');
    if (text !== undefined) { const i = o.querySelector('input'); if (!i) throw new Error('no input'); i.value = text; }
    const b = [...o.querySelectorAll('button')].find(x => x.textContent === label);
    if (!b) throw new Error(`no ${label}`);
    b.click();
  });
}

function mouse(el: EventTarget, type: string, x: number, y: number, extra: MouseEventInit = {}): void {
  el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...extra }));
}

const section = (d: FormDesign, kind = 'detail') => d.win.body.querySelector<HTMLElement>(`.fd-section[data-section="${kind}"]`)!;
const sheetRow = (name: string) => document.querySelector<HTMLElement>(`.fd-sheet .fd-prop[data-prop="${name}"]`);

it('draws a text box with the toolbox, sets a property, saves and reopens', async () => {
  const d = await open(null);
  expect(d.win.el.querySelector('.title-bar-text')!.textContent).toBe('Form1 : Form');
  // pick the Text Box tool and drag a rectangle in the detail section (jsdom: section at 0,0)
  (document.querySelector('.fd-tool[data-tool="TextBox"]') as HTMLButtonElement).click();
  mouse(section(d), 'mousedown', 100, 20);
  mouse(document, 'mousemove', 200, 37);
  mouse(document, 'mouseup', 200, 37);
  const box = d.def.controls.find(c => c.type === 'TextBox')!;
  expect(box).toMatchObject({ name: 'Text0', left: 1500, top: 300, width: 1500, height: 240 });
  expect(d.def.controls.find(c => c.attachedTo === box.id)?.props['Caption']).toBe('Text0:');
  expect(d.dirty).toBe(true);
  expect(document.querySelector('.fd-tool[data-tool="pointer"]')!.classList.contains('fd-tool-on')).toBe(true);
  expect(section(d).querySelector('.fd-ctl.selected')!.getAttribute('data-name')).toBe('Text0');

  // the property sheet edits the selected control
  d.win.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'F4', bubbles: true }));
  expect(document.querySelector<HTMLElement>('.fd-sheet')!.style.display).toBe('');
  expect(document.querySelector('.fd-sheet .title-bar-text')!.textContent).toBe('Text Box: Text0');
  const input = sheetRow('ControlSource')!.querySelector('input')!;
  input.value = 'City';
  input.dispatchEvent(new Event('change'));
  await vi.waitFor(() => expect(box.props['ControlSource']).toBe('City'));
  expect(section(d).querySelector('.fd-ctl[data-name="Text0"]')!.textContent).toBe('City');

  // Ctrl+S on a new form asks for its name
  d.win.el.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
  await answer('OK', 'Customer Entry');
  await vi.waitFor(() => expect(store.has('Customer Entry')).toBe(true));
  expect(d.dirty).toBe(false);
  const json = parseForm(store.get('Customer Entry')!);
  expect(json.controls.find(c => c.name === 'Text0')).toMatchObject({ type: 'TextBox', left: 1500, props: { ControlSource: 'City' } });
  d.win.close();
  expect(host.querySelector('.fd')).toBeNull();
  expect(document.querySelector('.fd-toolbox')).toBeNull();

  const again = await open('Customer Entry');
  expect(again.win.el.querySelector('.title-bar-text')!.textContent).toBe('Customer Entry : Form');
  expect(section(again).querySelector('.fd-ctl[data-name="Text0"]')!.textContent).toBe('City');
  expect(errors).toEqual([]);
});

it('moves label and control together, deletes, undoes, aligns', async () => {
  store.set('F', serializeForm(buildForm({ recordSource: 'Customers', fields: [{ name: 'ID' }, { name: 'City' }], layout: 'columnar' })));
  const d = await open('F');
  expect(document.querySelector<HTMLElement>('.fd-fieldlist')!.style.display).toBe('');
  const city = d.def.controls.find(c => c.name === 'City')!;
  const label = d.def.controls.find(c => c.attachedTo === city.id)!;
  const [l0, t0] = [label.left, city.left];
  const el = section(d).querySelector('.fd-ctl[data-name="City"]')!;
  mouse(el, 'mousedown', 10, 10);
  mouse(document, 'mousemove', 30, 10);
  mouse(document, 'mouseup', 30, 10);
  expect(city.left - t0).toBe(300);
  expect(label.left - l0).toBe(300);
  // arrow keys nudge (Ctrl: one pixel)
  d.win.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', ctrlKey: true, bubbles: true }));
  expect(city.left - t0).toBe(315);
  d.win.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
  expect(d.def.controls.some(c => c.name === 'City' || c.id === label.id)).toBe(false);
  d.win.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
  expect(d.def.controls.find(c => c.name === 'City')!.left - t0).toBe(315);
  d.win.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
  d.win.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
  expect(d.def.controls.find(c => c.name === 'City')!.left).toBe(t0);
  // Field List: fields dropped become bound controls of the right type
  const made = (d as unknown as { addFields(n: string[], k: string, x: number, y: number): { type: string }[] }).addFields(['Active'], 'detail', 3000, 1500);
  expect(made.map(c => c.type)).toEqual(['CheckBox', 'Label']);
});

it('the ... of an event property writes [Event Procedure] and opens the handler', async () => {
  store.set('Orders', serializeForm(newForm()));
  const d = await open('Orders');
  const btn = (d as unknown as { createControl(t: string, k: string, r: object): { id: string; name: string } }).createControl('CommandButton', 'detail', { left: 600, top: 600, width: 1440, height: 360 });
  d.win.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'F4', bubbles: true }));
  (document.querySelector('.fd-sheet-tab[data-tab="event"]') as HTMLElement).click();
  sheetRow('OnClick')!.querySelector<HTMLButtonElement>('.fd-prop-build')!.click();
  await vi.waitFor(() => expect(opened).toHaveLength(1));
  expect(opened[0]).toEqual({ form: 'Orders', code: '', proc: { name: `${btn.name}_Click`, params: '' } });
  expect(d.def.controls.find(c => c.id === btn.id)!.props['OnClick']).toBe(EVENT_PROCEDURE);
  expect(d.def.props.HasModule).toBe(true);
  // the form's own events: Form_BeforeUpdate(Cancel As Integer)
  (document.querySelector('.fd-corner') as HTMLElement).dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  expect(document.querySelector('.fd-sheet .title-bar-text')!.textContent).toBe('Form');
  sheetRow('BeforeUpdate')!.querySelector<HTMLButtonElement>('.fd-prop-build')!.click();
  await vi.waitFor(() => expect(opened).toHaveLength(2));
  expect(opened[1].proc).toEqual({ name: 'Form_BeforeUpdate', params: 'Cancel As Integer' });
  expect(d.def.props.events['BeforeUpdate']).toBe(EVENT_PROCEDURE);
});
