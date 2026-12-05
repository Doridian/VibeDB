// VibeDB's own icons (original artwork), as inline SVG. 16x16 for lists and toolbars, drawn on a 16-unit grid so they stay
// crisp; the Objects bar shows the same drawings at 32x32.

const svg = (body: string, size = 16) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 16 16" shape-rendering="crispEdges">${body}</svg>`;

const TABLE = '<rect x="1" y="2" width="14" height="12" fill="#fff" stroke="#000"/><rect x="1.5" y="2.5" width="13" height="3" fill="#000080"/>'
  + '<path d="M1 9.5h14M5.5 5v9M10.5 5v9" stroke="#000"/>';
const QUERY = '<rect x="1" y="3" width="9" height="11" fill="#fff" stroke="#000"/><rect x="1.5" y="3.5" width="8" height="2" fill="#000080"/>'
  + '<path d="M1 8.5h9M5.5 5v9" stroke="#000"/><circle cx="11" cy="6" r="3.5" fill="#ffff80" stroke="#000"/><path d="M13.5 8.5l2 2.5" stroke="#000" stroke-width="2"/>';
const FORM = '<rect x="1" y="1" width="14" height="14" fill="#c0c0c0" stroke="#000"/><rect x="1.5" y="1.5" width="13" height="3" fill="#000080"/>'
  + '<rect x="3" y="7" width="3" height="1" fill="#000"/><rect x="7" y="6" width="6" height="3" fill="#fff" stroke="#808080"/>'
  + '<rect x="3" y="11" width="3" height="1" fill="#000"/><rect x="7" y="10" width="6" height="3" fill="#fff" stroke="#808080"/>';
const REPORT = '<path d="M3 1h7l3 3v11H3z" fill="#fff" stroke="#000"/><path d="M10 1v3h3" fill="none" stroke="#000"/>'
  + '<path d="M5 6h6M5 8h6M5 10h6M5 12h4" stroke="#008080"/>';
const MODULE = '<path d="M3 1h7l3 3v11H3z" fill="#fff" stroke="#000"/><path d="M10 1v3h3" fill="none" stroke="#000"/>'
  + '<path d="M5 6h3M6 8h5M6 10h4M5 12h3" stroke="#000080"/>';
const NEW_ITEM = '<path d="M3 1h7l3 3v11H3z" fill="#fff" stroke="#000"/><path d="M10 1v3h3" fill="none" stroke="#000"/>'
  + '<path d="M8 6v6M5 9h6" stroke="#008000" stroke-width="2"/>';
const WIZARD = '<path d="M2 14L11 5" stroke="#000" stroke-width="2"/><path d="M12 1v2M12 7v2M9 4h2M13 4h2M10 2l1 1M14 2l-1 1M14 6l-1-1" stroke="#c08000"/>';
const DATABASE = '<ellipse cx="8" cy="3.5" rx="6" ry="2.5" fill="#40c0c0" stroke="#000"/>'
  + '<path d="M2 3.5v9c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5v-9" fill="#008080" stroke="#000"/><path d="M2 3.5c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5" fill="none" stroke="#000"/>';
const OPEN = '<path d="M1 4h5l1 1h6v9H1z" fill="#ffff80" stroke="#000"/><path d="M1 14l2-6h12l-2 6z" fill="#c0c000" stroke="#000"/>';
const DESIGN = '<rect x="1" y="1" width="12" height="12" fill="#fff" stroke="#000"/><path d="M3 4h8M3 7h5" stroke="#808080"/><path d="M8 15l1-3 6-6 2 2-6 6z" fill="#ffff00" stroke="#000"/>';
const DELETE = '<path d="M3 3l10 10M13 3L3 13" stroke="#c00000" stroke-width="2.5"/>';
const RUN = '<path d="M4 2v12l9-6z" fill="#008000" stroke="#004000"/>';
const STOP = '<rect x="3" y="3" width="10" height="10" fill="#000080"/>';
const IMMEDIATE = '<rect x="1" y="2" width="14" height="12" fill="#fff" stroke="#000"/><path d="M3 6l2 2-2 2M7 10h5" stroke="#000" fill="none"/>';

export const ICONS = {
  table: svg(TABLE), query: svg(QUERY), form: svg(FORM), report: svg(REPORT), module: svg(MODULE),
  newItem: svg(NEW_ITEM), wizard: svg(WIZARD), database: svg(DATABASE),
  open: svg(OPEN), design: svg(DESIGN), delete: svg(DELETE), run: svg(RUN), stop: svg(STOP), immediate: svg(IMMEDIATE),
};

export const BIG_ICONS = {
  table: svg(TABLE, 32), query: svg(QUERY, 32), form: svg(FORM, 32), report: svg(REPORT, 32), module: svg(MODULE, 32),
};

/** An icon as a data URL (for <img> and MdiOptions.icon). */
export const iconUrl = (markup: string): string => `data:image/svg+xml,${encodeURIComponent(markup)}`;
