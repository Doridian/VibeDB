// A stored form control (forms/formModel.ts) as a VibeBasic ControlDef, so VibeBasic's renderer draws it with the
// Win98 look and real run-time inputs. Coordinates stay twips, relative to the VibeBasic parent (a section, an option
// group's frame or a tab control's page).

import type { ControlDef, PropValue } from '@vb/model/types';
import { prop, type FormControl } from '../formModel';

const ALIGN: Record<string, number> = { left: 0, right: 1, center: 2 };

/** The VibeBasic control type a form control is drawn as. */
export function vbType(c: FormControl): ControlDef['type'] | null {
  switch (c.type) {
    case 'Label': case 'TextBox': case 'ComboBox': case 'ListBox': case 'CheckBox': case 'OptionButton':
    case 'CommandButton': case 'Image': case 'Line':
      return c.type;
    case 'ToggleButton': return 'CheckBox';
    case 'OptionGroup': return 'Frame';
    case 'Rectangle': return 'Shape';
    case 'TabControl': return 'SSTab';
    case 'Subform': return 'PictureBox';
    default: return null;
  }
}

/** `dx` / `dy`: what to subtract from the control's section coordinates (its parent's position). */
export function toVbControl(c: FormControl, dx: number, dy: number, parentId: string | null, extra: Record<string, PropValue> = {}): ControlDef | null {
  const type = vbType(c);
  if (!type) return null;
  const p = <T extends PropValue>(n: string) => prop(c, n) as unknown as T;
  const props: Record<string, PropValue> = {
    Left: c.left - dx, Top: c.top - dy, Width: c.width, Height: c.height,
    Visible: p<boolean>('Visible') !== false, Enabled: p<boolean>('Enabled') !== false,
  };
  const font = prop(c, 'Font');
  if (font && typeof font === 'object') props.Font = { ...font };
  const fore = prop(c, 'ForeColor');
  if (typeof fore === 'number') props.ForeColor = fore;
  const back = prop(c, 'BackColor');
  const tip = prop(c, 'ControlTipText');
  if (typeof tip === 'string' && tip) props.ToolTipText = tip;
  const align = ALIGN[String(prop(c, 'TextAlign') ?? '')];
  switch (c.type) {
    case 'Label':
      Object.assign(props, {
        Caption: String(prop(c, 'Caption') ?? ''), BackStyle: prop(c, 'BackStyle') === 'normal' ? 1 : 0,
        BorderStyle: prop(c, 'BorderStyle') === 'transparent' ? 0 : 1, Alignment: align ?? 0, WordWrap: true,
      });
      if (typeof back === 'number') props.BackColor = back;
      break;
    case 'TextBox':
      Object.assign(props, { Text: '', Alignment: align ?? 0, BorderStyle: prop(c, 'BorderStyle') === 'transparent' ? 0 : 1, Locked: !!prop(c, 'Locked'), MultiLine: c.height > 400 });
      if (typeof back === 'number') props.BackColor = back;
      break;
    case 'ComboBox':
      Object.assign(props, { Text: '', Style: 0, List: [] });
      if (typeof back === 'number') props.BackColor = back;
      break;
    case 'ListBox':
      Object.assign(props, { List: [] });
      if (typeof back === 'number') props.BackColor = back;
      break;
    case 'CheckBox': case 'OptionButton':
      Object.assign(props, { Caption: '', Value: c.type === 'CheckBox' ? 0 : false, BackColor: -2147483633 });
      break;
    case 'ToggleButton':
      Object.assign(props, { Caption: String(prop(c, 'Caption') ?? ''), Value: 0, Style: 1, BackColor: -2147483633 });
      break;
    case 'OptionGroup':
      Object.assign(props, { Caption: '', BorderStyle: prop(c, 'BorderStyle') === 'transparent' ? 0 : 1 });
      break;
    case 'CommandButton':
      Object.assign(props, { Caption: String(prop(c, 'Caption') ?? '') });
      break;
    case 'Image': {
      const pic = prop(c, 'Picture');
      Object.assign(props, { Stretch: prop(c, 'SizeMode') !== 'clip', BorderStyle: prop(c, 'BorderStyle') === 'transparent' ? 0 : 1 });
      if (typeof pic === 'string' && pic) props.Picture = { asset: pic };
      break;
    }
    case 'Line': {
      const slant = !!prop(c, 'LineSlant');
      delete props.Left; delete props.Top; delete props.Width; delete props.Height;
      const x1 = c.left - dx, y1 = c.top - dy, x2 = x1 + c.width, y2 = y1 + c.height;
      Object.assign(props, slant ? { X1: x1, Y1: y2, X2: x2, Y2: y1 } : { X1: x1, Y1: y1, X2: x2, Y2: y2 });
      const bc = prop(c, 'BorderColor');
      if (typeof bc === 'number') props.BorderColor = bc;
      props.BorderWidth = Math.max(1, Number(prop(c, 'BorderWidth')) || 1);
      break;
    }
    case 'Rectangle': {
      const bc = prop(c, 'BorderColor');
      Object.assign(props, {
        Shape: 0, BackStyle: prop(c, 'BackStyle') === 'normal' ? 1 : 0, FillStyle: 1,
        BorderStyle: prop(c, 'BorderStyle') === 'transparent' ? 0 : 1, BorderWidth: Math.max(1, Number(prop(c, 'BorderWidth')) || 1),
      });
      if (typeof bc === 'number') props.BorderColor = bc;
      if (typeof back === 'number') props.BackColor = back;
      break;
    }
    case 'TabControl':
      Object.assign(props, { Tabs: 1, Tab: 0, TabsPerRow: 8, Style: 1, TabHeight: 300, TabCaption: ['Page'], Caption: 'Page' });
      break;
    case 'Subform':
      Object.assign(props, { BorderStyle: prop(c, 'BorderStyle') === 'transparent' ? 0 : 1, BackColor: -2147483633 });
      break;
  }
  Object.assign(props, extra);
  return { id: c.id, type, name: c.name, index: null, parentId, props };
}
