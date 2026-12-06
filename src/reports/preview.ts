// The Print Preview window of a report: an MDI child with the pages on a grey desk, a toolbar (Print, zoom, one / two /
// multiple pages, Export to PDF, Close) and the page navigation bar at the bottom ("Page: |< < [ n ] > >|"). Clicking a
// page switches between Fit and 100%.
//
// Print: the pages go into a print-only container of this document and the browser / webview prints them (print CSS hides
// everything else), the path VibeBasic's inline host uses for its own print jobs.

import { createMdiWindow, type MdiWindow } from '@vb/ui98/mdiWindow';
import { h } from '@vb/ui98/dom';
import type { ReportLayout } from './engine';
import { PAGE_CSS, pageElement } from './pageView';
import { ICONS, iconUrl } from '../shell/icons';
import './reports.css';

export interface PreviewOptions {
  mdiHost: HTMLElement;
  title: string;
  layout: ReportLayout;
  offset?: number;
  /** Export to PDF (the shell asks for a file name and writes it); absent = no button. */
  exportPdf?(): void;
  /** Design view of the report; absent = no button. */
  design?(): void;
}

export type Zoom = 'fit' | number;
export type PagesShown = 1 | 2 | 4;

export interface ReportPreview {
  win: MdiWindow;
  readonly page: number;
  goTo(n: number): void;
  setZoom(z: Zoom): void;
  setPagesShown(n: PagesShown): void;
  print(): void;
  /** Replaces the pages (the report was run again). */
  update(layout: ReportLayout): void;
}

const styleAdded = new WeakSet<Document>();

function ensureStyle(doc: Document): void {
  if (styleAdded.has(doc)) return;
  styleAdded.add(doc);
  const st = doc.createElement('style');
  st.textContent = `${PAGE_CSS}
@media print {
  body > :not(.rp-print) { display: none !important; }
  .rp-print { display: block !important; position: static !important; }
  .rp-print .rp-page { break-after: page; page-break-after: always; box-shadow: none; }
  .rp-print .rp-page:last-child { break-after: auto; page-break-after: auto; }
}
.rp-print { display: none; }`;
  doc.head.appendChild(st);
}

/** Prints `layout`'s pages through the document's print. */
export function printLayout(doc: Document, layout: ReportLayout): void {
  ensureStyle(doc);
  const holder = h('div', { class: 'rp-print' });
  const pageStyle = doc.createElement('style');
  pageStyle.textContent = `@page { size: ${layout.paperSize === 9 ? 'A4' : 'letter'} ${layout.orientation}; margin: 0; }`;
  doc.head.appendChild(pageStyle);
  for (const p of layout.pages) holder.appendChild(pageElement(doc, p));
  doc.body.appendChild(holder);
  try { doc.defaultView?.print(); } catch { /* no printing here */ }
  // print() blocks in browsers; webviews may return at once and print later
  setTimeout(() => { holder.remove(); pageStyle.remove(); }, 1000);
}

export function openReportPreview(o: PreviewOptions): ReportPreview {
  const doc = o.mdiHost.ownerDocument;
  ensureStyle(doc);
  const off = o.offset ?? 0;
  const host = o.mdiHost.getBoundingClientRect();
  const win = createMdiWindow(o.mdiHost, {
    title: o.title, icon: iconUrl(ICONS.report), x: 20 + off * 22, y: 20 + off * 22,
    width: Math.max(480, Math.min(820, (host.width || 900) - 60)), height: Math.max(360, Math.min(700, (host.height || 700) - 50)), resizable: true,
  });
  let layout = o.layout;
  let page = 1;
  let zoom: Zoom = 'fit';
  let shown: PagesShown = 1;

  const desk = h('div', { class: 'rp-desk', tabindex: '0' });
  const zoomSel = h('select', { class: 'rp-zoom', 'aria-label': 'Zoom' },
    ...[['fit', 'Fit'], ['200', '200%'], ['150', '150%'], ['100', '100%'], ['75', '75%'], ['50', '50%'], ['25', '25%'], ['10', '10%']]
      .map(([v, t]) => h('option', { value: v }, t))) as HTMLSelectElement;
  zoomSel.addEventListener('change', () => api.setZoom(zoomSel.value === 'fit' ? 'fit' : Number(zoomSel.value)));
  const btn = (text: string, title: string, on: () => void, cls = '') => {
    const b = h('button', { type: 'button', title, class: `rp-btn ${cls}` }, text) as HTMLButtonElement;
    b.addEventListener('click', on);
    return b;
  };
  const one = btn('One Page', 'One Page', () => api.setPagesShown(1));
  const two = btn('Two Pages', 'Two Pages', () => api.setPagesShown(2));
  const multi = btn('Multiple Pages', 'Multiple Pages (2 x 2)', () => api.setPagesShown(4));
  const toolbar = h('div', { class: 'rp-toolbar' },
    ...(o.design ? [btn('Design', 'Design View', () => o.design!())] : []),
    btn('Print...', 'Print', () => api.print()),
    h('span', { class: 'rp-sep' }), zoomSel, one, two, multi, h('span', { class: 'rp-sep' }),
    ...(o.exportPdf ? [btn('Export PDF...', 'Export to PDF', () => o.exportPdf!())] : []),
    btn('Close', 'Close', () => win.close()));

  const pageInput = h('input', { type: 'text', class: 'rp-pageno', 'aria-label': 'Page number' }) as HTMLInputElement;
  const ofText = h('span', { class: 'rp-of' });
  const first = btn('|<', 'First Page', () => api.goTo(1), 'rp-nav');
  const prev = btn('<', 'Previous Page', () => api.goTo(page - step()), 'rp-nav');
  const next = btn('>', 'Next Page', () => api.goTo(page + step()), 'rp-nav');
  const last = btn('>|', 'Last Page', () => api.goTo(layout.pages.length), 'rp-nav');
  pageInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') { const n = parseInt(pageInput.value, 10); if (n) api.goTo(n); else render(); }
  });
  const nav = h('div', { class: 'rp-navbar' }, h('span', {}, 'Page:'), first, prev, pageInput, next, last, ofText);
  win.body.classList.add('rp-window');
  win.body.append(toolbar, desk, nav);

  const step = () => (shown === 1 ? 1 : shown);

  function scaleFor(): number {
    if (zoom !== 'fit') return zoom / 100;
    const p = layout.pages[0];
    if (!p) return 1;
    const cols = shown === 1 ? 1 : 2, rowsN = shown === 4 ? 2 : 1;
    const dw = (desk.clientWidth || 600) - 24 - (cols - 1) * 16, dh = (desk.clientHeight || 400) - 24 - (rowsN - 1) * 16;
    return Math.max(0.05, Math.min(dw / cols / (p.width / 15), dh / rowsN / (p.height / 15)));
  }

  function render(): void {
    const n = layout.pages.length;
    page = Math.max(1, Math.min(page, Math.max(1, n)));
    const k = scaleFor();
    const grid = h('div', { class: `rp-grid rp-grid-${shown}` });
    for (let i = 0; i < shown && page - 1 + i < n; i++) {
      const pg = layout.pages[page - 1 + i];
      const frame = h('div', { class: 'rp-sheet' });
      frame.style.width = `${(pg.width / 15) * k}px`;
      frame.style.height = `${(pg.height / 15) * k}px`;
      const el = pageElement(doc, pg);
      el.style.transform = `scale(${k})`;
      el.style.transformOrigin = '0 0';
      frame.appendChild(el);
      frame.addEventListener('click', () => api.setZoom(zoom === 'fit' ? 100 : 'fit'));
      grid.appendChild(frame);
    }
    if (!n) grid.appendChild(h('div', { class: 'rp-empty' }, 'The report has no pages.'));
    desk.replaceChildren(grid);
    pageInput.value = String(page);
    ofText.textContent = `of ${n}`;
    first.disabled = prev.disabled = page <= 1;
    next.disabled = last.disabled = page + step() - 1 >= n;
    zoomSel.value = zoom === 'fit' ? 'fit' : String(zoom);
    for (const [b, v] of [[one, 1], [two, 2], [multi, 4]] as const) b.classList.toggle('active', shown === v);
  }

  desk.addEventListener('keydown', e => {
    if (e.key === 'PageDown' || e.key === 'ArrowRight') { api.goTo(page + step()); e.preventDefault(); }
    else if (e.key === 'PageUp' || e.key === 'ArrowLeft') { api.goTo(page - step()); e.preventDefault(); }
    else if (e.key === 'Home' && e.ctrlKey) api.goTo(1);
    else if (e.key === 'End' && e.ctrlKey) api.goTo(layout.pages.length);
  });
  win.el.addEventListener('mdiresize', () => { if (zoom === 'fit') render(); });

  const api: ReportPreview = {
    win,
    get page() { return page; },
    goTo(n) { page = Math.max(1, Math.min(n, layout.pages.length)); render(); },
    setZoom(z) { zoom = z; render(); },
    setPagesShown(n) { shown = n; if (n > 1) zoom = 'fit'; render(); },
    print() { printLayout(doc, layout); },
    update(l) { layout = l; render(); },
  };
  render();
  // the window has its size only once it is in the document's layout
  requestAnimationFrame?.(() => render());
  return api;
}
