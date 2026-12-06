// The VBA side of a running form: `Me` (FormObject), its controls (ControlObj) and fields not on the form (FieldObj).
// They read and write through the FormRuntime, which owns the record, the buffer and the events.

import type { VBObject } from '@vb/lang/host';
import { VBRuntimeError } from '@vb/lang/errors';
import { Empty, Nothing, Null, toBool, toNumber, toStr, type VBValue } from '@vb/lang/values';
import type { FormControl } from '../formModel';
import type { Ctl, FormRuntime } from './formRuntime';

const lc = (s: string) => s.toLowerCase();

const FORM_PROPS = new Set([
  'controls', 'dirty', 'newrecord', 'recordset', 'recordsetclone', 'bookmark', 'filter', 'filteron', 'orderby', 'orderbyon',
  'recordsource', 'caption', 'name', 'allowedits', 'allowadditions', 'allowdeletions', 'dataentry', 'currentrecord', 'parent',
  'visible', 'form', 'vdbagg', 'activecontrol', 'count', 'defaultview', 'hwnd', 'painting', 'recordselectors', 'navigationbuttons',
  'openargs', 'modal', 'popup', 'currentview',
]);
const FORM_METHODS = new Set(['requery', 'refresh', 'undo', 'setfocus', 'recalc', 'repaint']);

export class FormObject implements VBObject {
  readonly vbTypeName = 'Form';
  readonly defaultMember = 'Controls';
  constructor(readonly rt: FormRuntime) {}

  hasMember(name: string): boolean {
    const l = lc(name);
    return FORM_PROPS.has(l) || !!this.rt.ctl(name) || this.rt.hasField(name);
  }

  getMember(name: string, args: VBValue[]): VBValue {
    const rt = this.rt, l = lc(name);
    switch (l) {
      case 'controls': {
        if (!args.length) return new ControlsObject(this);
        const key = args[0];
        const n = typeof key === 'number' ? rt.ctlAt(key)?.name : toStr(key);
        const c = n !== undefined ? rt.ctl(n) : undefined;
        if (c) return c.obj;
        if (n !== undefined && rt.hasField(n)) return new FieldObj(rt, n);
        if (n !== undefined && FORM_PROPS.has(lc(n)) && lc(n) !== 'controls') return this.getMember(n, []);   // [OpenArgs] in an expression
        throw new VBRuntimeError(2465, `VibeDB can't find the field '${toStr(key)}' referred to in your expression.`);
      }
      case 'count': return rt.def.controls.length;
      case 'dirty': return rt.dirty;
      case 'newrecord': return rt.isNewRecord;
      case 'recordset': case 'recordsetclone': return rt.recordsetClone() as unknown as VBValue;
      case 'bookmark': return rt.bookmark();
      case 'filter': return rt.props.Filter;
      case 'filteron': return rt.props.FilterOn;
      case 'orderby': return rt.props.OrderBy;
      case 'orderbyon': return rt.props.OrderByOn;
      case 'recordsource': return rt.props.RecordSource;
      case 'caption': return rt.caption;
      case 'name': return rt.name;
      case 'allowedits': return rt.props.AllowEdits;
      case 'allowadditions': return rt.props.AllowAdditions;
      case 'allowdeletions': return rt.props.AllowDeletions;
      case 'dataentry': return rt.props.DataEntry;
      case 'recordselectors': return rt.props.RecordSelectors;
      case 'navigationbuttons': return rt.props.NavigationButtons;
      case 'defaultview': return ({ single: 0, continuous: 1, datasheet: 2 } as const)[rt.props.DefaultView];
      case 'currentrecord': return rt.cur + 1;
      case 'parent': return rt.parent ? (args.length ? rt.parent.obj.getMember('Controls', args) : rt.parent.obj) : Nothing;
      case 'visible': return rt.parent ? true : rt.visible;
      case 'openargs': return rt.openArgs;
      case 'modal': return rt.isModal;
      case 'popup': return !!rt.props.PopUp || rt.isModal;
      case 'currentview': return rt.props.DefaultView === 'datasheet' ? 2 : 1;
      case 'painting': return true;
      case 'hwnd': return 0;
      case 'form': return args.length ? this.getMember('Controls', args) : this;
      case 'activecontrol': return rt.activeCtl?.obj ?? Nothing;
      case 'vdbagg': return rt.aggregate(toNumber(args[0]));
    }
    const c = rt.ctl(name);
    if (c) return args.length ? c.obj.getMember('Value', args) : c.obj;
    if (rt.hasField(name)) return new FieldObj(rt, name);
    throw new VBRuntimeError(438);
  }

  setMember(name: string, args: VBValue[], value: VBValue): void | Promise<void> {
    const rt = this.rt, l = lc(name);
    switch (l) {
      case 'controls': {
        const n = toStr(args[0]);
        const c = rt.ctl(n);
        if (c) return c.obj.setMember('Value', [], value);
        if (rt.hasField(n)) return rt.setFieldFromCode(n, value);
        throw new VBRuntimeError(2465);
      }
      case 'dirty':
        if (!toBool(value)) return rt.saveFromCode();
        return;
      case 'bookmark': return rt.setBookmark(value);
      case 'filter': rt.props.Filter = toStr(value); return rt.filterChanged(false);
      case 'filteron': rt.props.FilterOn = toBool(value); return rt.filterChanged(true);
      case 'orderby': rt.props.OrderBy = toStr(value); return rt.filterChanged(false);
      case 'orderbyon': rt.props.OrderByOn = toBool(value); return rt.filterChanged(true);
      case 'recordsource': return rt.setRecordSource(toStr(value));
      case 'caption': rt.setCaption(toStr(value)); return;
      case 'allowedits': rt.props.AllowEdits = toBool(value); rt.refreshAll(); return;
      case 'allowadditions': rt.props.AllowAdditions = toBool(value); rt.refreshAll(); return;
      case 'allowdeletions': rt.props.AllowDeletions = toBool(value); return;
      case 'dataentry': rt.props.DataEntry = toBool(value); return rt.requery();
      case 'visible': rt.setVisible(toBool(value)); return;
      case 'painting': return;
    }
    const c = rt.ctl(name);
    if (c) return c.obj.setMember('Value', args, value);
    if (rt.hasField(name)) return rt.setFieldFromCode(name, value);
    throw new VBRuntimeError(438);
  }

  callMethod(name: string, args: VBValue[]): VBValue | Promise<VBValue> {
    const rt = this.rt;
    switch (lc(name)) {
      case 'requery': return rt.requery().then(() => Empty);
      case 'refresh': return rt.refresh().then(() => Empty);
      case 'undo': rt.undoRecord(); return Empty;
      case 'recalc': return rt.recalc().then(() => Empty);
      case 'repaint': return Empty;
      case 'setfocus': rt.focusForm(); return Empty;
    }
    if (FORM_METHODS.has(lc(name))) return Empty;
    if (args.length && this.hasMember(name)) return this.getMember(name, args);
    throw new VBRuntimeError(438);
  }

  peekMember(name: string): VBValue | undefined {
    try { return lc(name) === 'recordset' || lc(name) === 'recordsetclone' ? undefined : this.getMember(name, []); } catch { return undefined; }
  }
}

/** Me.Controls: Item(name or index) and Count. */
class ControlsObject implements VBObject {
  readonly vbTypeName = 'Controls';
  readonly defaultMember = 'Item';
  constructor(private readonly form: FormObject) {}
  hasMember(name: string): boolean { return ['item', 'count'].includes(lc(name)); }
  getMember(name: string, args: VBValue[]): VBValue {
    if (lc(name) === 'count') return this.form.rt.def.controls.length;
    if (!args.length) throw new VBRuntimeError(450);
    return this.form.getMember('Controls', args);
  }
  setMember(): void { throw new VBRuntimeError(438); }
  callMethod(name: string, args: VBValue[]): VBValue { return this.getMember(name, args); }
  items(): VBObject[] { return this.form.rt.allCtls().map(c => c.obj); }
}

const CTL_PROPS = new Set([
  'value', 'text', 'oldvalue', 'visible', 'enabled', 'locked', 'caption', 'name', 'controlsource', 'backcolor', 'forecolor',
  'left', 'top', 'width', 'height', 'tag', 'listindex', 'listcount', 'column', 'itemdata', 'rowsource', 'form', 'defaultvalue',
  'controltype', 'parent', 'sourceobject', 'boundcolumn', 'columncount', 'selected', 'tabstop', 'statusbartext', 'controltiptext',
  'linkchildfields', 'linkmasterfields', 'fontbold', 'section', 'optionvalue', 'format', 'inputmask', 'limittolist', 'seltext',
  'selstart', 'sellength', 'pages', 'pageindex',
]);
const CONTROL_TYPE: Record<string, number> = {
  Label: 100, Rectangle: 101, Line: 102, Image: 103, CommandButton: 104, OptionButton: 105, CheckBox: 106, OptionGroup: 107,
  TextBox: 109, ListBox: 110, ComboBox: 111, Subform: 112, PageBreak: 118, ToggleButton: 122, TabControl: 123, Page: 124,
};

export class ControlObj implements VBObject {
  readonly vbTypeName: string;
  readonly defaultMember: string;
  constructor(private readonly rt: FormRuntime, readonly c: Ctl) {
    this.vbTypeName = c.c.type === 'Subform' ? 'SubForm' : c.c.type;
    this.defaultMember = c.c.type === 'Subform' ? 'Form' : c.c.type === 'Label' || c.c.type === 'CommandButton' ? 'Caption' : 'Value';
  }

  hasMember(name: string): boolean { return CTL_PROPS.has(lc(name)); }

  getMember(name: string, args: VBValue[]): VBValue {
    const rt = this.rt, c = this.c;
    switch (lc(name)) {
      case 'value': return rt.ctlValue(c);
      case 'text': return rt.ctlText(c);
      case 'oldvalue': return rt.ctlOldValue(c);
      case 'name': return c.name;
      case 'controltype': return CONTROL_TYPE[c.c.type] ?? 0;
      case 'parent': return args.length ? rt.obj.getMember('Controls', args) : rt.obj;
      case 'form': {
        const child = rt.subform(c);
        if (!child) throw new VBRuntimeError(2467, 'The expression you entered refers to an object that is closed or doesn\'t exist.');
        return args.length ? child.obj.getMember('Controls', args) : child.obj;   // Child.Form!Field parses as Child.Form("Field")
      }
      case 'column': return rt.column(c, toNumber(args[0]), args.length > 1 ? toNumber(args[1]) : undefined);
      case 'listcount': return rt.listRows(c).length;
      case 'itemdata': return rt.itemData(c, toNumber(args[0]));
      case 'listindex': return rt.listIndex(c);
      case 'left': return c.c.left;
      case 'top': return c.c.top;
      case 'width': return c.c.width;
      case 'height': return c.c.height;
      case 'section': return ['detail', 'formHeader', 'formFooter', 'pageHeader', 'pageFooter'].indexOf(c.c.section);
      case 'seltext': case 'selstart': case 'sellength': return rt.selection(c, lc(name));
      case 'pages': {
        if (c.c.type !== 'TabControl') throw new VBRuntimeError(438);
        const list = new PagesObject(rt, c);
        return args.length ? list.getMember('Item', args) : list;
      }
    }
    const v = rt.ctlProp(c, name);
    return v === undefined ? Empty : v === null ? Null : typeof v === 'object' ? Empty : v;
  }

  setMember(name: string, _args: VBValue[], value: VBValue): void | Promise<void> {
    const rt = this.rt, c = this.c;
    switch (lc(name)) {
      case 'value': case 'text': return rt.setValueFromCode(c, value);
      case 'form': throw new VBRuntimeError(438);
      case 'rowsource': rt.setCtlProp(c, 'RowSource', toStr(value)); return rt.requeryList(c);
      case 'sourceobject': rt.setCtlProp(c, 'SourceObject', toStr(value)); return rt.reloadSubform(c);
      case 'left': case 'top': case 'width': case 'height': return rt.moveCtl(c, lc(name), toNumber(value));
      case 'selstart': case 'sellength': return;
    }
    const v: string | number | boolean = typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string' ? value : toStr(value);
    rt.setCtlProp(c, name, v);
  }

  callMethod(name: string, args: VBValue[]): VBValue | Promise<VBValue> {
    const rt = this.rt, c = this.c;
    switch (lc(name)) {
      case 'setfocus': return rt.setFocusFromCode(c).then(() => Empty);
      case 'requery': return (c.c.type === 'Subform' ? rt.subform(c)?.requery() ?? Promise.resolve() : rt.requeryList(c)).then(() => Empty);
      case 'undo': rt.undoControl(c); return Empty;
      case 'dropdown': return Empty;
    }
    if (args.length && this.hasMember(name)) return this.getMember(name, args);
    throw new VBRuntimeError(438);
  }

  peekMember(name: string): VBValue | undefined {
    try { return lc(name) === 'form' ? undefined : this.getMember(name, []); } catch { return undefined; }
  }
}

/** A field of the record source that has no control (Me!Field, Me.Field). */
export class FieldObj implements VBObject {
  readonly vbTypeName = 'Field';
  readonly defaultMember = 'Value';
  constructor(private readonly rt: FormRuntime, private readonly field: string) {}
  hasMember(name: string): boolean { return ['value', 'name', 'oldvalue'].includes(lc(name)); }
  getMember(name: string): VBValue {
    if (lc(name) === 'name') return this.field;
    if (lc(name) === 'oldvalue') return this.rt.fieldOldValue(this.field);
    return this.rt.fieldValue(this.field);
  }
  setMember(_name: string, _args: VBValue[], value: VBValue): void | Promise<void> { return this.rt.setFieldFromCode(this.field, value); }
  callMethod(): VBValue { throw new VBRuntimeError(438); }
  peekMember(name: string): VBValue | undefined { try { return this.getMember(name); } catch { return undefined; } }
}

/** A Tab Control's Pages: Count and Item(index or name), also `Pages(i)`. */
class PagesObject implements VBObject {
  readonly vbTypeName = 'Pages';
  readonly defaultMember = 'Item';
  constructor(private readonly rt: FormRuntime, private readonly tab: Ctl) {}
  private pages() { return this.rt.pagesOf(this.tab.c); }
  hasMember(name: string): boolean { return ['item', 'count'].includes(lc(name)); }
  getMember(name: string, args: VBValue[]): VBValue {
    const pages = this.pages();
    if (lc(name) === 'count') return pages.length;
    if (!args.length) throw new VBRuntimeError(450);
    const key = args[0];
    const page = typeof key === 'string' ? pages.find(p => lc(p.name) === lc(key)) : pages[toNumber(key)];
    if (!page) throw new VBRuntimeError(2465, `VibeDB can't find the field '${toStr(key)}' referred to in your expression.`);
    return new PageObj(this.rt, this.tab, page);
  }
  setMember(): void { throw new VBRuntimeError(438); }
  callMethod(name: string, args: VBValue[]): VBValue { return this.getMember(name, args); }
  items(): VBObject[] { return this.pages().map(p => new PageObj(this.rt, this.tab, p)); }
}

/** One page: Name, Caption, PageIndex, Visible, Enabled. */
class PageObj implements VBObject {
  readonly vbTypeName = 'Page';
  readonly defaultMember = 'Caption';
  constructor(private readonly rt: FormRuntime, private readonly tab: Ctl, private readonly page: FormControl) {}
  hasMember(name: string): boolean { return ['name', 'caption', 'pageindex', 'visible', 'enabled', 'controltype', 'parent'].includes(lc(name)); }
  getMember(name: string): VBValue {
    const rt = this.rt, p = this.page;
    switch (lc(name)) {
      case 'name': return p.name;
      case 'caption': return String(rt.pageProp(p, 'Caption') ?? p.name);
      case 'pageindex': return rt.pagesOf(this.tab.c).indexOf(p);
      case 'visible': return rt.pageProp(p, 'Visible') !== false;
      case 'enabled': return rt.pageProp(p, 'Enabled') !== false;
      case 'controltype': return 124;
      case 'parent': return this.tab.obj;
    }
    throw new VBRuntimeError(438);
  }
  setMember(name: string, _args: VBValue[], value: VBValue): void {
    switch (lc(name)) {
      case 'caption': this.rt.setPageProp(this.tab, this.page, 'Caption', toStr(value)); return;
      case 'visible': this.rt.setPageProp(this.tab, this.page, 'Visible', toBool(value)); return;
      case 'enabled': this.rt.setPageProp(this.tab, this.page, 'Enabled', toBool(value)); return;
    }
    throw new VBRuntimeError(438);
  }
  callMethod(): VBValue { throw new VBRuntimeError(438); }
  peekMember(name: string): VBValue | undefined { try { return this.getMember(name); } catch { return undefined; } }
}
