// The Switchboard Manager's model: pages of up to 8 items, kept in the table "Switchboard Items" (so re-opening the manager
// edits them), and the generator that turns them into an ordinary form "Switchboard" whose module is plain VBA (a
// Select Case on the page and the item, DoCmd.OpenForm ...). There is no macro language: the form and its code are the
// switchboard, and the manager only rewrites them.

import type { DbValue } from '../backend/vdbApi';
import type { VdbFile } from '../db/vdbFile';
import { COLOR, newForm, section, serializeForm, type FormControl, type FormDef } from '../forms/formModel';
import { SchemaStore } from '../schema/schemaStore';
import { newField } from '../schema/types';

export const SWITCHBOARD_TABLE = 'Switchboard Items';
export const SWITCHBOARD_FORM = 'Switchboard';
export const MAX_ITEMS = 8;

/** The item commands (the numbers are what the table stores, as in the classic tool). */
export const Cmd = { GoTo: 1, AddForm: 2, EditForm: 3, OpenReport: 4, Design: 5, Exit: 6, RunCode: 8 } as const;
export type CmdId = (typeof Cmd)[keyof typeof Cmd];

export const COMMANDS: { id: CmdId; label: string }[] = [
  { id: Cmd.GoTo, label: 'Go to Switchboard' },
  { id: Cmd.AddForm, label: 'Open Form in Add Mode' },
  { id: Cmd.EditForm, label: 'Open Form in Edit Mode' },
  { id: Cmd.OpenReport, label: 'Open Report' },
  { id: Cmd.Design, label: 'Design Application' },
  { id: Cmd.Exit, label: 'Exit Application' },
  { id: Cmd.RunCode, label: 'Run Code' },
];

export interface SwItem {
  text: string;
  command: CmdId;
  /** Go to Switchboard: the page's id; a form or report name; the function to run; empty for the others. */
  argument: string;
}
export interface SwPage { id: number; name: string; items: SwItem[] }
/** The first page is the main switchboard (the one the form opens on). */
export interface SwModel { pages: SwPage[] }

export const emptyModel = (): SwModel => ({ pages: [{ id: 1, name: 'Main Switchboard', items: [] }] });

export const needsArgument = (c: CmdId): boolean => c !== Cmd.Design && c !== Cmd.Exit;

// -- the table ------------------------------------------------------------------------------------------------------------

/** Reads the items from the table (an empty model when there is none yet). */
export async function loadSwitchboard(vdb: VdbFile): Promise<SwModel> {
  if (!(await vdb.tables()).some(t => t.toLowerCase() === SWITCHBOARD_TABLE.toLowerCase())) return emptyModel();
  const r = await vdb.query(`SELECT SwitchboardID, ItemNumber, ItemText, Command, Argument FROM [${SWITCHBOARD_TABLE}] ORDER BY SwitchboardID, ItemNumber`);
  const pages = new Map<number, SwPage>();
  const page = (id: number) => { let p = pages.get(id); if (!p) pages.set(id, p = { id, name: `Page ${id}`, items: [] }); return p; };
  for (const [sid, num, text, cmd, arg] of r.rows) {
    const p = page(Number(sid));
    if (Number(num) === 0) p.name = String(text ?? '');
    else if (COMMANDS.some(c => c.id === Number(cmd))) p.items.push({ text: String(text ?? ''), command: Number(cmd) as CmdId, argument: String(arg ?? '') });
  }
  const list = [...pages.values()].sort((a, b) => a.id - b.id);
  return list.length ? { pages: list } : emptyModel();
}

/** Writes the items (the table is made when missing; its rows are replaced in one transaction). */
export async function saveSwitchboardTable(vdb: VdbFile, m: SwModel): Promise<void> {
  if (!(await vdb.tables()).some(t => t.toLowerCase() === SWITCHBOARD_TABLE.toLowerCase())) {
    await new SchemaStore(vdb).create({
      name: SWITCHBOARD_TABLE, description: 'Written by the Switchboard Manager: the pages and items of the Switchboard form.',
      fields: [
        { ...newField('SwitchboardID', 'number'), numberSize: 'long', required: true },
        { ...newField('ItemNumber', 'number'), numberSize: 'long', required: true },
        { ...newField('ItemText', 'text'), size: 255 },
        { ...newField('Command', 'number'), numberSize: 'long' },
        { ...newField('Argument', 'text'), size: 255 },
      ],
      indexes: [{ name: 'PrimaryKey', primary: true, fields: [{ name: 'SwitchboardID' }, { name: 'ItemNumber' }] }],
    });
  }
  const t = `[${SWITCHBOARD_TABLE}]`;
  await vdb.transaction(async tx => {
    await tx.execute(`DELETE FROM ${t}`);
    const ins = (row: DbValue[]) => tx.execute(`INSERT INTO ${t} (SwitchboardID, ItemNumber, ItemText, Command, Argument) VALUES (?, ?, ?, ?, ?)`, row);
    for (const p of m.pages) {
      await ins([p.id, 0, p.name, null, null]);
      for (let i = 0; i < p.items.length; i++) await ins([p.id, i + 1, p.items[i].text, p.items[i].command, p.items[i].argument]);
    }
  });
}

// -- the form -------------------------------------------------------------------------------------------------------------

export interface GenOptions {
  /** DoCmd.OpenReport exists (the Open Report command works). */
  reports: boolean;
}

const q = (s: string) => `"${s.replace(/"/g, '""').replace(/[\r\n]+/g, ' ')}"`;

/** The VBA statement an item runs. */
export function itemStatement(it: SwItem, m: SwModel, o: GenOptions): string {
  switch (it.command) {
    case Cmd.GoTo: {
      const target = m.pages.find(p => String(p.id) === it.argument);
      return target ? `ShowPage ${target.id}` : `' Go to Switchboard: page ${it.argument || '?'} does not exist`;
    }
    case Cmd.AddForm: return it.argument ? `DoCmd.OpenForm ${q(it.argument)}, acNormal, , , acFormAdd` : "' Open Form in Add Mode: no form chosen";
    case Cmd.EditForm: return it.argument ? `DoCmd.OpenForm ${q(it.argument)}, acNormal, , , acFormEdit` : "' Open Form in Edit Mode: no form chosen";
    case Cmd.OpenReport:
      if (!it.argument) return "' Open Report: no report chosen";
      return o.reports ? `DoCmd.OpenReport ${q(it.argument)}, acViewPreview` : `' Open Report ${q(it.argument)}: reports are not available in this version`;
    case Cmd.Design: return 'DoCmd.SelectObject acForm, , True';
    case Cmd.Exit: return 'DoCmd.Quit';
    case Cmd.RunCode: return it.argument ? `Application.Run ${q(it.argument)}` : "' Run Code: no function chosen";
  }
}

/** The form module: the page's labels and buttons, and what each button does. */
export function switchboardCode(m: SwModel, o: GenOptions): string {
  const L: string[] = [
    'Option Compare Database',
    'Option Explicit',
    '',
    "' Generated by the Switchboard Manager (Tools > Database Utilities). Change the items there:",
    "' saving them there writes this form and its code again, so edits made here are lost.",
    '',
    'Private CurrentPage As Long',
    '',
    'Private Sub Form_Open(Cancel As Integer)',
    `    ShowPage ${m.pages[0].id}`,
    'End Sub',
    '',
    'Private Sub ShowPage(PageID As Long)',
    '    CurrentPage = PageID',
    '    Select Case PageID',
  ];
  for (const p of m.pages) {
    L.push(`    Case ${p.id}`, `        Me!lblTitle.Caption = ${q(p.name)}`);
    for (let i = 1; i <= MAX_ITEMS; i++) {
      const it = p.items[i - 1];
      if (it) L.push(`        Me!lblItem${i}.Caption = ${q(it.text)}`, `        Me!lblItem${i}.Visible = True`, `        Me!cmdItem${i}.Visible = True`);
      else L.push(`        Me!lblItem${i}.Visible = False`, `        Me!cmdItem${i}.Visible = False`);
    }
  }
  L.push('    End Select', 'End Sub', '');
  for (let i = 1; i <= MAX_ITEMS; i++) {
    L.push(`Private Sub cmdItem${i}_Click()`, `    RunItem ${i}`, 'End Sub', '');
    L.push(`Private Sub lblItem${i}_Click()`, `    RunItem ${i}`, 'End Sub', '');
  }
  L.push('Private Sub RunItem(Item As Long)', '    Select Case CurrentPage');
  for (const p of m.pages) {
    L.push(`    Case ${p.id}`, '        Select Case Item');
    p.items.forEach((it, i) => L.push(`        Case ${i + 1}`, `            ${itemStatement(it, m, o)}`));
    L.push('        End Select');
  }
  L.push('    End Select', 'End Sub', '');
  return L.join('\n');
}

const BLUE = 0x800000;   // dark blue (VB colours are BGR)
const TITLE = { name: 'MS Sans Serif', size: 16, bold: true, italic: false, underline: false };
const ITEM = { name: 'MS Sans Serif', size: 12, bold: false, italic: false, underline: false };

/** The Switchboard form: a title bar, then eight rows of a button and a label. */
export function generateSwitchboardForm(m: SwModel, o: GenOptions): FormDef {
  const f = newForm();
  Object.assign(f.props, {
    Caption: 'Switchboard', Width: 6480, RecordSelectors: false, NavigationButtons: false, DividingLines: false, ScrollBars: 'neither',
    AutoCenter: true, HasModule: true, events: { OnOpen: '[Event Procedure]' },
  });
  const header = section(f, 'formHeader'), detail = section(f, 'detail');
  header.enabled = true;
  header.height = 840;
  header.backColor = BLUE;
  section(f, 'formFooter').enabled = false;
  detail.height = 360 + MAX_ITEMS * 540;
  let n = 0;
  const add = (type: FormControl['type'], name: string, sec: FormControl['section'], left: number, top: number, width: number, height: number, props: FormControl['props']) => {
    f.controls.push({ id: `sw${++n}`, name, type, section: sec, parentId: null, left, top, width, height, props });
  };
  add('Label', 'lblTitle', 'formHeader', 360, 200, 5760, 440, { Caption: m.pages[0].name, Font: TITLE, ForeColor: COLOR.white });
  for (let i = 1; i <= MAX_ITEMS; i++) {
    const top = 240 + (i - 1) * 540;
    add('CommandButton', `cmdItem${i}`, 'detail', 720, top, 420, 420, { Caption: '', OnClick: '[Event Procedure]' });
    add('Label', `lblItem${i}`, 'detail', 1380, top + 50, 4800, 320, { Caption: '', Font: ITEM, OnClick: '[Event Procedure]' });
  }
  f.code = switchboardCode(m, o);
  return f;
}

/** Writes the table and the form (replacing an earlier "Switchboard"). */
export async function writeSwitchboard(vdb: VdbFile, m: SwModel, o: GenOptions): Promise<void> {
  await saveSwitchboardTable(vdb, m);
  await vdb.saveObject('form', SWITCHBOARD_FORM, serializeForm(generateSwitchboardForm(m, o)));
}
