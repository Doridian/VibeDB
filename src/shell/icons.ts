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
const SAVE = '<rect x="1.5" y="1.5" width="13" height="13" fill="#000080" stroke="#000"/><rect x="4" y="2" width="8" height="5" fill="#fff"/>'
  + '<rect x="4" y="10" width="8" height="4" fill="#c0c0c0"/><rect x="9" y="3" width="2" height="3" fill="#000080"/>';
// sort: the letters A and Z stacked in the order of the sort, with an arrow beside them
const LETTERS_AZ = '<path d="M1 7l2-6 2 6M1.8 5h2.4" fill="none" stroke="#000080"/><path d="M1 9h4l-4 6h4" fill="none" stroke="#800000"/>';
const LETTERS_ZA = '<path d="M1 1h4l-4 6h4" fill="none" stroke="#800000"/><path d="M1 15l2-6 2 6M1.8 13h2.4" fill="none" stroke="#000080"/>';
const ARROW_DOWN = '<path d="M11 1v11" stroke="#000"/><path d="M8 10l3 4 3-4z" fill="#000"/>';
const FUNNEL = '<path d="M1 2h11l-4 5v6l-3 2V7z" fill="#ffff80" stroke="#000"/>';
const SELECTION = '<rect x="9.5" y="9.5" width="6" height="5" fill="#000080" stroke="#000"/>';
const EXCLUDE = '<path d="M10 9l5 5M15 9l-5 5" stroke="#c00000" stroke-width="2"/>';
const FIND = '<circle cx="6" cy="6" r="4.5" fill="#c0ffff" stroke="#000"/><path d="M9.5 9.5l5 5" stroke="#000" stroke-width="2.5"/>';
const STAR = '<path d="M7 2v10M2 7h10M3.5 3.5l7 7M10.5 3.5l-7 7" stroke="#000" stroke-width="1.5"/>';
const NEW_RECORD = '<path d="M1 4l5 4-5 4z" fill="#000"/><path d="M11 3v8M7 7h8M8.2 4.2l5.6 5.6M13.8 4.2l-5.6 5.6" stroke="#000" stroke-width="1.3"/>';
const DELETE_RECORD = '<rect x="1.5" y="4.5" width="13" height="7" fill="#000080" stroke="#000"/><path d="M5 5l6 6M11 5l-6 6" stroke="#ff4040" stroke-width="2"/>';

/** The record selector glyphs of a datasheet: the current record, a record being edited, the new-record row. */
export const SELECTOR = {
  current: svg('<path d="M5 3l6 5-6 5z" fill="#000"/>'),
  editing: svg('<path d="M3 13l1-3 7-7 2 2-7 7z" fill="#fff" stroke="#000"/><path d="M3 13l1-3 2 2z" fill="#000"/>'),
  star: svg(`<g transform="translate(1 1)">${STAR}</g>`),
};

export const ICONS = {
  table: svg(TABLE), query: svg(QUERY), form: svg(FORM), report: svg(REPORT), module: svg(MODULE),
  newItem: svg(NEW_ITEM), wizard: svg(WIZARD), database: svg(DATABASE),
  open: svg(OPEN), design: svg(DESIGN), delete: svg(DELETE), run: svg(RUN), stop: svg(STOP), immediate: svg(IMMEDIATE),
  save: svg(SAVE), sortAsc: svg(LETTERS_AZ + ARROW_DOWN), sortDesc: svg(LETTERS_ZA + ARROW_DOWN),
  filterSelection: svg(FUNNEL + SELECTION), filterExclude: svg(FUNNEL + EXCLUDE),
  removeFilter: svg(`${FUNNEL}<path d="M10 9l5 5M15 9l-5 5" stroke="#000" stroke-width="1.5"/>`), find: svg(FIND),
  newRecord: svg(NEW_RECORD), deleteRecord: svg(DELETE_RECORD),
};

export const BIG_ICONS = {
  table: svg(TABLE, 32), query: svg(QUERY, 32), form: svg(FORM, 32), report: svg(REPORT, 32), module: svg(MODULE, 32),
};

/** An icon as a data URL (for <img> and MdiOptions.icon). */
export const iconUrl = (markup: string): string => `data:image/svg+xml,${encodeURIComponent(markup)}`;
