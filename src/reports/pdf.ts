// Export to PDF: a small, dependency-free PDF 1.4 writer for laid-out report pages. Text uses the standard fonts
// (Helvetica, Times, Courier with their bold / oblique faces, WinAnsiEncoding), whose metrics the engine wrapped with;
// lines and rectangles are vector paths. Images are not written (a grey frame marks them). The file is plain ASCII
// (strings are hex), so it can be saved through a text file write.

import type { FontValue } from '@vb/model/types';
import type { Prim, ReportLayout } from './engine';
import { familyOf, textWidth } from './textMetrics';

const pt = (twips: number) => +(twips / 20).toFixed(2);

function rgb(c: number): string {
  const n = c < 0 ? 0 : c;
  const r = n & 0xff, g = (n >> 8) & 0xff, b = (n >> 16) & 0xff;
  return `${+(r / 255).toFixed(3)} ${+(g / 255).toFixed(3)} ${+(b / 255).toFixed(3)}`;
}

const FONT_NAMES = [
  'Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique',
  'Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic',
  'Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique',
];

function fontIndex(f: FontValue): number {
  const fam = familyOf(f.name);
  return (fam === 'serif' ? 4 : fam === 'mono' ? 8 : 0) + (f.bold ? 1 : 0) + (f.italic ? 2 : 0);
}

// Unicode → WinAnsi for the characters outside Latin-1 that cp1252 has
const CP1252: Record<number, number> = {
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02c6: 0x88, 0x2030: 0x89,
  0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95,
  0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f,
};

function hexString(s: string): string {
  let out = '';
  for (const ch of s) {
    const u = ch.codePointAt(0)!;
    const b = u < 0x80 || (u >= 0xa0 && u <= 0xff) ? u : CP1252[u] ?? 0x3f;
    out += b.toString(16).padStart(2, '0');
  }
  return `<${out}>`;
}

function primOps(p: Prim, pageH: number): string {
  const Y = (y: number) => pt(pageH - y);
  switch (p.k) {
    case 'rect': {
      let s = '';
      if (p.fill !== null) s += `${rgb(p.fill)} rg ${pt(p.x)} ${Y(p.y + p.h)} ${pt(p.w)} ${pt(p.h)} re f\n`;
      if (p.stroke !== null) s += `${rgb(p.stroke)} RG ${pt(p.width)} w ${pt(p.x)} ${Y(p.y + p.h)} ${pt(p.w)} ${pt(p.h)} re S\n`;
      return s;
    }
    case 'line':
      return `${rgb(p.color)} RG ${pt(p.width)} w ${pt(p.x1)} ${Y(p.y1)} m ${pt(p.x2)} ${Y(p.y2)} l S\n`;
    case 'image':
      return `0.6 0.6 0.6 RG 0.5 w ${pt(p.x)} ${Y(p.y + p.h)} ${pt(p.w)} ${pt(p.h)} re S\n`;
    case 'text': {
      const f = fontIndex(p.font);
      let s = `q ${pt(p.x)} ${Y(p.y + Math.max(p.h, p.lineHeight))} ${pt(p.w)} ${pt(Math.max(p.h, p.lineHeight))} re W n BT /F${f} ${p.font.size} Tf ${rgb(p.color)} rg\n`;
      p.lines.forEach((line, i) => {
        if (!line) return;
        const w = textWidth(line, p.font);
        const x = p.align === 'right' ? p.x + p.w - w : p.align === 'center' ? p.x + (p.w - w) / 2 : p.x;
        // baseline: about 80% down the line box
        const base = p.y + i * p.lineHeight + p.lineHeight * 0.8;
        s += `1 0 0 1 ${pt(x)} ${Y(base)} Tm ${hexString(line)} Tj\n`;
      });
      s += 'ET Q\n';
      if (p.font.underline) {
        p.lines.forEach((line, i) => {
          const w = textWidth(line, p.font);
          const x = p.align === 'right' ? p.x + p.w - w : p.align === 'center' ? p.x + (p.w - w) / 2 : p.x;
          const yy = p.y + i * p.lineHeight + p.lineHeight * 0.9;
          s += `${rgb(p.color)} RG 0.5 w ${pt(x)} ${Y(yy)} m ${pt(x + w)} ${Y(yy)} l S\n`;
        });
      }
      return s;
    }
  }
}

/** The PDF file for `layout`, as an ASCII string. */
export function reportPdf(layout: ReportLayout, title = 'Report'): string {
  const objs: string[] = [];
  const add = (s: string) => { objs.push(s); return objs.length; };
  const catalog = add('');
  const pagesObj = add('');
  const fontObjs = FONT_NAMES.map(n => add(`<< /Type /Font /Subtype /Type1 /BaseFont /${n} /Encoding /WinAnsiEncoding >>`));
  const fontDict = `<< ${fontObjs.map((o, i) => `/F${i} ${o} 0 R`).join(' ')} >>`;
  const kids: number[] = [];
  for (const page of layout.pages) {
    const content = page.prims.map(p => primOps(p, page.height)).join('');
    const c = add(`<< /Length ${content.length} >>\nstream\n${content}endstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${pt(page.width)} ${pt(page.height)}] /Resources << /Font ${fontDict} >> /Contents ${c} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map(k => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  const info = add(`<< /Title ${hexString(title)} /Producer (VibeDB) >>`);
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
}
