// Drawing laid-out report pages as DOM: one white sheet per page with its primitives absolutely positioned (1 px = 15
// twips at 100%). Shared by the Print Preview window and printing.

import { vbColorToCss } from '@vb/model/colors';
import type { Prim, ReportPage } from './engine';
import { cssFamily } from './textMetrics';

const px = (twips: number) => `${twips / 15}px`;

function primEl(doc: Document, p: Prim): HTMLElement | SVGElement {
  switch (p.k) {
    case 'text': {
      const el = doc.createElement('div');
      el.className = 'rp-text';
      const f = p.font;
      el.style.cssText = `left:${px(p.x)};top:${px(p.y)};width:${px(p.w)};height:${px(Math.max(p.h, p.lineHeight))};`
        + `font-family:${cssFamily(f.name)};font-size:${f.size * 96 / 72}px;line-height:${px(p.lineHeight)};`
        + `font-weight:${f.bold ? 700 : 400};font-style:${f.italic ? 'italic' : 'normal'};text-decoration:${f.underline ? 'underline' : 'none'};`
        + `color:${vbColorToCss(p.color)};text-align:${p.align}`;
      for (const line of p.lines) {
        const l = doc.createElement('div');
        l.textContent = line || ' ';
        el.appendChild(l);
      }
      return el;
    }
    case 'line': {
      const ns = 'http://www.w3.org/2000/svg';
      const svg = doc.createElementNS(ns, 'svg');
      const x = Math.min(p.x1, p.x2), y = Math.min(p.y1, p.y2);
      const w = Math.abs(p.x2 - p.x1), h = Math.abs(p.y2 - p.y1);
      const pad = p.width;
      svg.setAttribute('class', 'rp-line');
      svg.setAttribute('style', `left:${px(x - pad)};top:${px(y - pad)};width:${px(w + 2 * pad)};height:${px(h + 2 * pad)}`);
      svg.setAttribute('viewBox', `${x - pad} ${y - pad} ${w + 2 * pad} ${h + 2 * pad}`);
      const line = doc.createElementNS(ns, 'line');
      line.setAttribute('x1', String(p.x1)); line.setAttribute('y1', String(p.y1));
      line.setAttribute('x2', String(p.x2)); line.setAttribute('y2', String(p.y2));
      line.setAttribute('stroke', vbColorToCss(p.color));
      line.setAttribute('stroke-width', String(p.width));
      svg.appendChild(line);
      return svg;
    }
    case 'rect': {
      const el = doc.createElement('div');
      el.className = 'rp-rect';
      el.style.cssText = `left:${px(p.x)};top:${px(p.y)};width:${px(p.w)};height:${px(p.h)};`
        + (p.fill !== null ? `background:${vbColorToCss(p.fill)};` : '')
        + (p.stroke !== null ? `border:${Math.max(1, p.width / 15)}px solid ${vbColorToCss(p.stroke)};box-sizing:border-box;` : '');
      return el;
    }
    case 'image': {
      const el = doc.createElement('img');
      el.className = 'rp-image';
      el.src = p.src;
      el.alt = '';
      el.style.cssText = `left:${px(p.x)};top:${px(p.y)};width:${px(p.w)};height:${px(p.h)};object-fit:${p.sizeMode === 'stretch' ? 'fill' : p.sizeMode === 'zoom' ? 'contain' : 'none'};object-position:left top`;
      return el;
    }
  }
}

/** One page as a sheet at 100% (its size in CSS px is the paper's). */
export function pageElement(doc: Document, page: ReportPage): HTMLElement {
  const el = doc.createElement('div');
  el.className = 'rp-page';
  el.dataset.page = String(page.number);
  el.style.width = px(page.width);
  el.style.height = px(page.height);
  for (const p of page.prims) el.appendChild(primEl(doc, p));
  return el;
}

export const PAGE_CSS = `
.rp-page { position: relative; background: #fff; overflow: hidden; color: #000; }
.rp-page > * { position: absolute; }
.rp-text { overflow: hidden; white-space: pre; }
.rp-text > div { overflow: hidden; text-overflow: clip; }
.rp-line { overflow: visible; }
`;
