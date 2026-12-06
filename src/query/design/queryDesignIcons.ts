// Toolbar and window icons of the Query Design view (original artwork on the 16x16 grid, like src/shell/icons.ts).

const svg = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" shape-rendering="crispEdges">${body}</svg>`;

const GRID = '<rect x="1.5" y="2.5" width="13" height="11" fill="#fff" stroke="#000"/><path d="M1.5 6.5h13M1.5 10.5h13M6.5 2.5v11M10.5 2.5v11" stroke="#808080"/>';

export const QUERY_ICONS = {
  design: svg(`${GRID}<rect x="2" y="3" width="4" height="3" fill="#000080"/>`),
  sql: svg('<rect x="1.5" y="1.5" width="13" height="13" fill="#fff" stroke="#000"/><path d="M4 5h6M4 8h8M4 11h5" stroke="#000080" stroke-width="1.5"/>'),
  datasheet: svg(`${GRID}<rect x="2" y="3" width="13" height="3" fill="#c0c0c0"/>`),
  type: svg('<rect x="1.5" y="3.5" width="9" height="10" fill="#fff" stroke="#000"/><path d="M1.5 7.5h9M5.5 3.5v10" stroke="#808080"/><path d="M10 9l5 0M12.5 6.5v5" stroke="#008000" stroke-width="2"/>'),
  showTable: svg('<rect x="1.5" y="3.5" width="9" height="10" fill="#fff" stroke="#000"/><rect x="2" y="4" width="8" height="2" fill="#000080"/><path d="M1.5 8.5h9" stroke="#808080"/><path d="M11 5l4 0M13 3v4" stroke="#000" stroke-width="2"/>'),
  totals: svg('<path d="M12 3H4l4.5 5L4 13h8" fill="none" stroke="#000" stroke-width="2"/>'),
  ask: svg('<path d="M2.5 2.5h11v8h-6l-3 3v-3h-2z" fill="#ffffe1" stroke="#000"/><path d="M6 5.5c0-1.5 3-1.5 3 0 0 1-1.5 1-1.5 2" fill="none" stroke="#000"/><rect x="7.2" y="8.4" width="1" height="1" fill="#000"/>'),
  properties: svg('<rect x="1.5" y="1.5" width="13" height="13" fill="#fff" stroke="#000"/><path d="M3 4h3M3 8h3M3 12h3" stroke="#000"/><path d="M8 4h5M8 8h5M8 12h5" stroke="#808080"/>'),
  window: svg('<rect x="1.5" y="3.5" width="9" height="10" fill="#fff" stroke="#000"/><rect x="2" y="4" width="8" height="2" fill="#000080"/><circle cx="11" cy="6" r="3.5" fill="#ffff80" stroke="#000"/><path d="M13.5 8.5l2 2.5" stroke="#000" stroke-width="2"/>'),
};
