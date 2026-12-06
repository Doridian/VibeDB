// Text widths for report layout, without a DOM: the standard PDF font metrics (Helvetica, Helvetica-Bold, Courier), which
// Arial and Liberation Sans match. The engine wraps text with these, the preview draws the lines it was given in a
// metric-compatible font, and the PDF writer uses the same standard fonts, so all three agree on where lines break.

import type { FontValue } from '@vb/model/types';

// widths per 1000 em of characters 32..126
const HELV = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556,
  278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667,
  611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833,
  556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
const HELV_BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556,
  333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667,
  611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889,
  611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];

export type FontFamily = 'sans' | 'serif' | 'mono';

export function familyOf(name: string): FontFamily {
  if (/courier|mono|consol|lucida console/i.test(name)) return 'mono';
  if (/times|serif|georgia|garamond|book/i.test(name) && !/sans/i.test(name)) return 'serif';
  return 'sans';
}

/** The CSS font-family for a report font: metric-compatible faces first. */
export function cssFamily(name: string): string {
  switch (familyOf(name)) {
    case 'mono': return '"Courier New", "Liberation Mono", Courier, monospace';
    case 'serif': return '"Times New Roman", "Liberation Serif", Times, serif';
    default: return 'Arial, "Liberation Sans", Helvetica, sans-serif';
  }
}

/** The width of `text` in twips. */
export function textWidth(text: string, font: FontValue): number {
  const fam = familyOf(font.name);
  let units = 0;
  if (fam === 'mono') units = text.length * 600;
  else {
    const table = font.bold ? HELV_BOLD : HELV;
    for (const ch of text) {
      const c = ch.charCodeAt(0);
      units += c >= 32 && c <= 126 ? table[c - 32] : 556;
    }
    if (fam === 'serif') units *= 0.92;
  }
  // 1 pt = 20 twips
  return (units / 1000) * font.size * 20;
}

/** The line height of a font, twips. */
export const lineHeight = (font: FontValue) => Math.round(font.size * 20 * 1.15);

/** Wraps `text` into lines no wider than `width` twips (words broken only when one is wider than a line). */
export function wrapText(text: string, width: number, font: FontValue): string[] {
  const out: string[] = [];
  for (const para of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (textWidth(para, font) <= width) { out.push(para); continue; }
    let line = '';
    for (const word of para.split(/(\s+)/)) {
      if (!word) continue;
      const next = line + word;
      if (textWidth(next, font) <= width || !line.trim()) {
        if (textWidth(next, font) <= width) { line = next; continue; }
        // one word wider than the line: break it
        let part = line;
        for (const ch of word) {
          if (textWidth(part + ch, font) > width && part) { out.push(part); part = ''; }
          part += ch;
        }
        line = part;
        continue;
      }
      out.push(line.trimEnd());
      line = /^\s+$/.test(word) ? '' : word;
    }
    out.push(line.trimEnd());
  }
  return out;
}

/** Cuts `text` to fit `width` (a text box that cannot grow shows what fits). */
export function fitText(text: string, width: number, font: FontValue): string {
  if (textWidth(text, font) <= width) return text;
  let s = text;
  while (s && textWidth(s, font) > width) s = s.slice(0, -1);
  return s;
}
