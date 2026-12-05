// How a control looks in Form Design: close to how it will look in Form view (sunken white text boxes with their
// control source, raised buttons, check boxes, the combo arrow ...), drawn with plain DOM at 15 twips per pixel.

import type { FontValue } from '@vb/model/types';
import { h } from '@vb/ui98/dom';
import { COLOR, DEFAULT_FONT, prop, type FormControl, type FormDef } from '../formModel';
import { TWIPS_PER_PX } from './designOps';

/** A VB colour (&HBBGGRR, or a negative system colour) as CSS. */
export function cssColor(v: unknown, fallback = '#000'): string {
  if (typeof v !== 'number') return fallback;
  if (v < 0) {
    switch (v) {
      case COLOR.buttonFace: return '#c0c0c0';
      case COLOR.window: return '#fff';
      case COLOR.windowText: case COLOR.buttonText: return '#000';
      case -2147483632: return '#808080';   // button shadow
      case -2147483635: return '#000080';   // highlight
      default: return fallback;
    }
  }
  const r = v & 0xff, g = (v >> 8) & 0xff, b = (v >> 16) & 0xff;
  return `rgb(${r}, ${g}, ${b})`;
}

export const px = (twips: number) => Math.round(twips / TWIPS_PER_PX);

function applyFont(el: HTMLElement, c: FormControl): void {
  const f = { ...DEFAULT_FONT, ...((prop<FontValue>(c, 'Font') ?? {}) as Partial<FontValue>) };
  el.style.fontFamily = `"${f.name}", "Microsoft Sans Serif", Tahoma, Arial, sans-serif`;
  el.style.fontSize = `${Math.round(f.size * 1.375)}px`;
  if (f.bold) el.style.fontWeight = 'bold';
  if (f.italic) el.style.fontStyle = 'italic';
  if (f.underline) el.style.textDecoration = 'underline';
}

const EFFECT_CLASS: Record<string, string> = {
  raised: 'fd-fx-raised', sunken: 'fd-fx-sunken', etched: 'fd-fx-etched', shadowed: 'fd-fx-shadowed', chiseled: 'fd-fx-chiseled',
};

function borderCss(c: FormControl, el: HTMLElement): void {
  const fx = String(prop(c, 'SpecialEffect') ?? 'flat');
  if (fx !== 'flat' && EFFECT_CLASS[fx]) { el.classList.add(EFFECT_CLASS[fx]); return; }
  const style = String(prop(c, 'BorderStyle') ?? 'transparent');
  if (style === 'transparent') return;
  const width = Math.max(1, Number(prop(c, 'BorderWidth') ?? 0));
  const css = style === 'solid' ? 'solid' : style.toLowerCase().includes('dot') ? 'dotted' : 'dashed';
  el.style.border = `${width}px ${css} ${cssColor(prop(c, 'BorderColor') ?? COLOR.black)}`;
}

const textAlign = (c: FormControl, numeric = false) => {
  const a = String(prop(c, 'TextAlign') ?? 'general');
  return a === 'general' ? (numeric ? 'right' : 'left') : a;
};

/** The text a data control shows in design: its control source, or "Unbound". */
function sourceText(c: FormControl): string {
  const src = prop<string>(c, 'ControlSource');
  return src ? String(src) : 'Unbound';
}

/** The inside of a control (the caller positions it and adds selection handles). */
export function controlBody(c: FormControl, def: FormDef, activePage?: string | null): HTMLElement {
  const body = h('div', { class: `fd-cb fd-cb-${c.type}` });
  const back = (fallback: string) => {
    if (String(prop(c, 'BackStyle') ?? 'normal') === 'transparent') return;
    body.style.background = cssColor(prop(c, 'BackColor'), fallback);
  };
  switch (c.type) {
    case 'Label':
      applyFont(body, c);
      back('transparent');
      borderCss(c, body);
      body.style.color = cssColor(prop(c, 'ForeColor'));
      body.style.textAlign = textAlign(c);
      body.textContent = String(prop(c, 'Caption') ?? '');
      break;
    case 'TextBox':
      applyFont(body, c);
      back('#fff');
      borderCss(c, body);
      body.style.color = cssColor(prop(c, 'ForeColor'));
      body.style.textAlign = textAlign(c);
      body.textContent = sourceText(c);
      break;
    case 'ComboBox': {
      applyFont(body, c);
      body.style.background = cssColor(prop(c, 'BackColor'), '#fff');
      borderCss(c, body);
      body.append(h('span', { class: 'fd-cb-text' }, sourceText(c)), h('span', { class: 'fd-combo-arrow' }));
      break;
    }
    case 'ListBox':
      applyFont(body, c);
      body.style.background = cssColor(prop(c, 'BackColor'), '#fff');
      borderCss(c, body);
      body.textContent = sourceText(c);
      break;
    case 'CheckBox':
      body.append(h('span', { class: 'fd-check' }));
      break;
    case 'OptionButton':
      body.append(h('span', { class: 'fd-radio' }));
      break;
    case 'ToggleButton': case 'CommandButton':
      applyFont(body, c);
      body.style.color = cssColor(prop(c, 'ForeColor'));
      body.textContent = String(prop(c, 'Caption') ?? '');
      break;
    case 'OptionGroup':
      back('transparent');
      borderCss(c, body);
      break;
    case 'Image': {
      borderCss(c, body);
      const pic = String(prop(c, 'Picture') ?? '');
      if (pic.startsWith('data:') || /^https?:/.test(pic)) {
        const mode = String(prop(c, 'SizeMode') ?? 'clip');
        body.style.background = `url("${pic}") no-repeat ${mode === 'clip' ? 'left top' : 'center'} / ${mode === 'stretch' ? '100% 100%' : mode === 'zoom' ? 'contain' : 'auto'}`;
      } else {
        body.classList.add('fd-cb-empty-image');
      }
      break;
    }
    case 'Line': {
      const w = px(c.width), hh = px(c.height);
      const color = cssColor(prop(c, 'BorderColor') ?? COLOR.black);
      const bw = Math.max(1, Number(prop(c, 'BorderWidth') ?? 0));
      const slant = !!prop(c, 'LineSlant');
      const dash = String(prop(c, 'BorderStyle') ?? 'solid');
      const dashArr = dash === 'solid' || dash === 'transparent' ? '' : dash.toLowerCase().includes('dot') ? ` stroke-dasharray="1 2"` : ` stroke-dasharray="4 2"`;
      body.innerHTML = `<svg width="${Math.max(w, 1)}" height="${Math.max(hh, 1)}" style="overflow:visible;position:absolute;left:0;top:0">`
        + `<line x1="0" y1="${slant ? hh : 0}" x2="${w}" y2="${slant ? 0 : hh}" stroke="${color}" stroke-width="${bw}"${dashArr}/></svg>`;
      break;
    }
    case 'Rectangle':
      back('transparent');
      borderCss(c, body);
      break;
    case 'PageBreak':
      break;
    case 'TabControl': {
      applyFont(body, c);
      const pages = def.controls.filter(p => p.parentId === c.id && p.type === 'Page')
        .sort((a, b) => Number(prop(a, 'PageIndex') ?? 0) - Number(prop(b, 'PageIndex') ?? 0));
      const shown = pages.find(p => p.id === activePage) ?? pages[0];
      const strip = h('div', { class: 'fd-tabs-strip' }, ...pages.map(p => h('span', { class: `fd-tab${p === shown ? ' fd-tab-on' : ''}`, dataset: { page: p.id } }, String(prop(p, 'Caption') || p.name))));
      body.append(strip, h('div', { class: 'fd-tabs-panel' }));
      break;
    }
    case 'Subform': {
      borderCss(c, body);
      const src = String(prop(c, 'SourceObject') ?? '');
      body.textContent = src ? src.replace(/^Form\./i, '') : 'Unbound';
      break;
    }
    case 'Page':
      break;
  }
  return body;
}
