// The Expression Builder: a Win98 dialog with an expression box, operator buttons and three panes (folders, items,
// values), as in the classic database tool. Reusable: Form Design (ControlSource, DefaultValue, ValidationRule, ...) and
// the table designer's property boxes use `expressionBuilder`. The folder tree is DOM-free data (`buildTree`).

import { h } from '@vb/ui98/dom';
import { showDialog98 } from '@vb/ui98/dialogs';
import type { QuerySource } from '../query/queryTypes';
import './expressionBuilder.css';

/** What the dialog can offer besides the built-in folders. */
export interface ExpressionContext {
  /** The "this form" folder: its name and its controls (inserted as `[Name]`). */
  form?: { name: string; controls: string[] };
  /** Tables and queries; their fields are listed lazily (inserted as `[Table]![Field]`). */
  sources?(): Promise<QuerySource[]>;
  fields?(source: string): Promise<string[]>;
}

export interface ExprItem {
  label: string;
  /** Text pasted into the expression. `«name»` marks a placeholder that gets selected after pasting. */
  insert: string;
  /** Third pane: values of the item. */
  values?: ExprItem[];
}

export interface ExprFolder {
  label: string;
  folders?: ExprFolder[];
  items?: ExprItem[];
  /** Filled in when the folder is first selected (tables → fields). */
  load?: () => Promise<void>;
}

const fn = (name: string, args = ''): ExprItem => ({ label: name, insert: args ? `${name}(${args})` : `${name}()` });
const f = (label: string, ...items: ExprItem[]): ExprFolder => ({ label, items });

export const FUNCTION_CATEGORIES: ExprFolder[] = [
  f('Conversion', fn('CBool', '«expr»'), fn('CByte', '«expr»'), fn('CCur', '«expr»'), fn('CDate', '«expr»'), fn('CDbl', '«expr»'),
    fn('CInt', '«expr»'), fn('CLng', '«expr»'), fn('CSng', '«expr»'), fn('CStr', '«expr»'), fn('CVar', '«expr»'),
    fn('Asc', '«string»'), fn('Chr', '«code»'), fn('Hex', '«number»'), fn('Oct', '«number»'), fn('Str', '«number»'),
    fn('Val', '«string»'), fn('Format', '«expr», «format»')),
  f('Date/Time', fn('Date'), fn('Now'), fn('Time'), fn('Timer'), fn('Year', '«date»'), fn('Month', '«date»'), fn('Day', '«date»'),
    fn('Weekday', '«date»'), fn('Hour', '«time»'), fn('Minute', '«time»'), fn('Second', '«time»'),
    fn('DateAdd', '«interval», «number», «date»'), fn('DateDiff', '«interval», «date1», «date2»'),
    fn('DatePart', '«interval», «date»'), fn('DateSerial', '«year», «month», «day»'), fn('DateValue', '«string»'),
    fn('TimeSerial', '«hour», «minute», «second»'), fn('MonthName', '«month»'), fn('WeekdayName', '«weekday»')),
  f('Domain Aggregate', fn('DAvg', '«expr», «domain»'), fn('DCount', '«expr», «domain»'), fn('DFirst', '«expr», «domain»'),
    fn('DLast', '«expr», «domain»'), fn('DLookup', '«expr», «domain»'), fn('DMax', '«expr», «domain»'),
    fn('DMin', '«expr», «domain»'), fn('DSum', '«expr», «domain»')),
  f('Math', fn('Abs', '«number»'), fn('Atn', '«number»'), fn('Cos', '«number»'), fn('Exp', '«number»'), fn('Fix', '«number»'),
    fn('Int', '«number»'), fn('Log', '«number»'), fn('Rnd'), fn('Round', '«number», «digits»'), fn('Sgn', '«number»'),
    fn('Sin', '«number»'), fn('Sqr', '«number»'), fn('Tan', '«number»')),
  f('Program Flow', fn('IIf', '«expr», «truepart», «falsepart»'), fn('Nz', '«variant», «valueifnull»'),
    fn('Choose', '«index», «choice1», «choice2»'), fn('Switch', '«expr1», «value1», «expr2», «value2»')),
  f('Text', fn('Left', '«string», «length»'), fn('Right', '«string», «length»'), fn('Mid', '«string», «start», «length»'),
    fn('Len', '«string»'), fn('LCase', '«string»'), fn('UCase', '«string»'), fn('Trim', '«string»'), fn('LTrim', '«string»'),
    fn('RTrim', '«string»'), fn('InStr', '«start», «string1», «string2»'), fn('Replace', '«expression», «find», «replace»'),
    fn('Space', '«number»'), fn('String', '«number», «character»'), fn('StrComp', '«string1», «string2»'),
    fn('StrReverse', '«string»'), fn('Format', '«expr», «format»')),
  f('Inspection', fn('IsNull', '«expr»'), fn('IsNumeric', '«expr»'), fn('IsDate', '«expr»'), fn('IsEmpty', '«expr»'),
    fn('VarType', '«expr»')),
];

const op = (s: string): ExprItem => ({ label: s, insert: s });
export const OPERATORS: ExprFolder[] = [
  f('Arithmetic', op('+'), op('-'), op('*'), op('/'), op('\\'), op('^'), op('Mod')),
  f('Comparison', op('='), op('<>'), op('<'), op('>'), op('<='), op('>='), op('Between'), op('Like'), op('In'), op('Is Null'), op('Is Not Null')),
  f('Logical', op('And'), op('Or'), op('Not'), op('Xor'), op('Eqv'), op('Imp')),
  f('String', op('&'), op('Like')),
];

export const CONSTANTS: ExprItem[] = [op('True'), op('False'), op('Null'), op('Yes'), op('No')];

/** The buttons under the expression box. */
export const OPERATOR_BUTTONS = ['+', '-', '/', '*', '&', '=', '>', '<', '<>', 'And', 'Or', 'Not', 'Like', '(', ')'];

export const bracket = (name: string) => `[${name}]`;

/** The root folders for a context. Tables and queries load their members on demand. */
export function buildTree(ctx: ExpressionContext): ExprFolder[] {
  const tree: ExprFolder[] = [];
  if (ctx.form) tree.push({ label: ctx.form.name || 'Form', items: ctx.form.controls.map(c => ({ label: c, insert: bracket(c) })) });
  if (ctx.sources) {
    for (const [label, kind] of [['Tables', 'table'], ['Queries', 'query']] as const) {
      const root: ExprFolder = { label, folders: [] };
      root.load = async () => {
        if (root.folders!.length) return;
        for (const s of (await ctx.sources!()).filter(x => x.kind === kind)) {
          const sub: ExprFolder = { label: s.name, items: [] };
          sub.load = async () => {
            if (sub.items!.length) return;
            const names = (await ctx.fields?.(s.name).catch(() => [] as string[])) ?? [];
            sub.items = names.map(n => ({ label: n, insert: `${bracket(s.name)}!${bracket(n)}` }));
          };
          root.folders!.push(sub);
        }
      };
      tree.push(root);
    }
  }
  tree.push({ label: 'Functions', folders: [{ label: 'Built-In Functions', folders: FUNCTION_CATEGORIES }] });
  tree.push({ label: 'Constants', items: CONSTANTS });
  tree.push({ label: 'Operators', folders: OPERATORS });
  return tree;
}

interface TextBoxLike {
  value: string;
  selectionStart: number;
  selectionEnd: number;
  focus?(): void;
  setSelectionRange?(a: number, b: number): void;
}

/**
 * Pastes `text` into `box` over its selection and selects the first `«placeholder»` of it (so typing replaces it).
 * Returns the new value (also set on the box).
 */
export function pasteInto(box: TextBoxLike, text: string): string {
  const a = box.selectionStart ?? box.value.length, b = box.selectionEnd ?? a;
  const before = box.value.slice(0, a), after = box.value.slice(b);
  const lead = /^[[\w«]/.test(text) && before && !/[\s(=]$/.test(before) ? ' ' : '';
  box.value = before + lead + text + after;
  const m = /«[^»]*»/.exec(text);
  const start = before.length + lead.length;
  if (m) box.setSelectionRange?.(start + m.index, start + m.index + m[0].length);
  else box.setSelectionRange?.(start + text.length, start + text.length);
  box.focus?.();
  return box.value;
}

const OPERATOR_TEXT = (s: string) => (s === '(' || s === ')' ? s : ` ${s} `);

export interface ExpressionBuilderOptions {
  initial: string;
  context: ExpressionContext;
  title?: string;
}

/** The Expression Builder dialog. Resolves with the expression, or null when cancelled. */
export async function expressionBuilder(doc: Document, o: ExpressionBuilderOptions): Promise<string | null> {
  const tree = buildTree(o.context);
  const box = h('textarea', { class: 'eb98-box', spellcheck: false, 'data-autofocus': '' }) as HTMLTextAreaElement;
  box.value = o.initial;
  const history = [o.initial];
  const remember = () => { if (history[history.length - 1] !== box.value) history.push(box.value); };
  box.addEventListener('input', remember);

  const ops = h('div', { class: 'eb98-ops' }, ...OPERATOR_BUTTONS.map(s => {
    const b = h('button', { type: 'button', class: 'eb98-op', title: s }, s) as HTMLButtonElement;
    b.addEventListener('click', () => { pasteInto(box, OPERATOR_TEXT(s)); remember(); });
    return b;
  }));

  const paneFolders = h('div', { class: 'eb98-pane eb98-folders', role: 'tree', tabindex: '0' });
  const paneItems = h('div', { class: 'eb98-pane eb98-items', role: 'listbox', tabindex: '0' });
  const paneValues = h('div', { class: 'eb98-pane eb98-values', role: 'listbox', tabindex: '0' });

  const open = new Set<ExprFolder>();
  let curFolder: ExprFolder | null = null;
  let curItem: ExprItem | null = null;
  let curValue: ExprItem | null = null;

  const paste = () => {
    const it = curValue ?? curItem;
    if (it) { pasteInto(box, it.insert); remember(); }
  };

  const renderValues = () => {
    paneValues.replaceChildren(...(curItem?.values ?? []).map(v => {
      const el = h('div', { class: `eb98-row${v === curValue ? ' selected' : ''}`, role: 'option' }, v.label);
      el.addEventListener('click', () => { curValue = v; renderValues(); });
      el.addEventListener('dblclick', () => { curValue = v; paste(); });
      return el;
    }));
  };
  const renderItems = () => {
    paneItems.replaceChildren(...(curFolder?.items ?? []).map(it => {
      const el = h('div', { class: `eb98-row${it === curItem ? ' selected' : ''}`, role: 'option', dataset: { item: it.label } }, it.label);
      el.addEventListener('click', () => { curItem = it; curValue = null; renderItems(); renderValues(); });
      el.addEventListener('dblclick', () => { curItem = it; curValue = null; paste(); renderItems(); renderValues(); });
      return el;
    }));
  };
  const renderFolders = () => {
    const rows: HTMLElement[] = [];
    const walk = (fs: ExprFolder[], depth: number) => {
      for (const fo of fs) {
        const kids = !!fo.folders;
        const el = h('div', { class: `eb98-row${fo === curFolder ? ' selected' : ''}`, role: 'treeitem', dataset: { folder: fo.label }, style: { paddingLeft: `${4 + depth * 12}px` } },
          h('span', { class: 'eb98-twisty' }, kids ? (open.has(fo) ? '−' : '+') : ''), fo.label);
        el.addEventListener('click', () => void selectFolder(fo));
        rows.push(el);
        if (kids && open.has(fo)) walk(fo.folders!, depth + 1);
      }
    };
    walk(tree, 0);
    paneFolders.replaceChildren(...rows);
  };
  const selectFolder = async (fo: ExprFolder) => {
    curFolder = fo; curItem = null; curValue = null;
    if (fo.folders) { if (open.has(fo)) open.delete(fo); else open.add(fo); }
    if (fo.load) await fo.load().catch(() => {});
    renderFolders(); renderItems(); renderValues();
  };
  renderFolders();

  const undo = () => { if (history.length > 1) history.pop(); box.value = history[history.length - 1]; box.focus(); };

  const content = h('div', { class: 'eb98' },
    box,
    ops,
    h('div', { class: 'eb98-panes' }, paneFolders, paneItems, paneValues));
  const r = await showDialog98(doc, {
    title: o.title ?? 'Expression Builder', content, buttonsSide: true,
    buttons: [
      { label: 'OK', value: 'ok', default: true }, { label: 'Cancel', value: 'cancel', cancel: true },
      { label: 'Undo', value: 'undo', action: undo }, { label: 'Paste', value: 'paste', action: paste },
    ],
  });
  return r === 'ok' ? box.value.trim() : null;
}
