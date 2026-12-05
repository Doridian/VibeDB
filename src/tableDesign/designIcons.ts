// Toolbar and row-selector icons of the Table Design view (original artwork, 16x16 grid; same style as src/shell/icons.ts).

const svg = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" shape-rendering="crispEdges">${body}</svg>`;

export const DESIGN_ICONS = {
  save: svg('<path d="M1.5 1.5h11l2 2v11h-13z" fill="#008080" stroke="#000"/><rect x="4" y="2" width="7" height="5" fill="#fff" stroke="#000"/>'
    + '<rect x="4" y="9" width="8" height="5" fill="#c0c0c0" stroke="#000"/><rect x="9" y="10" width="2" height="3" fill="#000"/>'),
  key: svg('<circle cx="5" cy="5" r="3.5" fill="#ffe040" stroke="#000"/><circle cx="4" cy="4" r="1" fill="#fff" stroke="none"/>'
    + '<path d="M7.5 7.5L14 14M11 11l2-2M13 13l2-2" stroke="#000" stroke-width="2" fill="none"/>'),
  indexes: svg('<rect x="1.5" y="1.5" width="9" height="12" fill="#fff" stroke="#000"/><path d="M3 4h6M3 7h6M3 10h6" stroke="#808080"/>'
    + '<path d="M13 4v9M11 11l2 3 2-3" stroke="#000080" fill="none" stroke-width="1.5"/>'),
  insertRows: svg('<rect x="1.5" y="9.5" width="13" height="5" fill="#fff" stroke="#000"/><path d="M6 9v5" stroke="#000"/>'
    + '<path d="M8 1.5v6M5 4.5h6" stroke="#008000" stroke-width="2"/>'),
  deleteRows: svg('<rect x="1.5" y="9.5" width="13" height="5" fill="#fff" stroke="#000"/><path d="M6 9v5" stroke="#000"/>'
    + '<path d="M5 2l6 6M11 2L5 8" stroke="#c00000" stroke-width="2"/>'),
  properties: svg('<rect x="1.5" y="1.5" width="13" height="13" fill="#fff" stroke="#000"/><path d="M3 4h4M3 7h4M3 10h4" stroke="#000"/>'
    + '<rect x="8" y="3" width="5" height="2" fill="#000080"/><rect x="8" y="6" width="5" height="2" fill="#000080"/><rect x="8" y="9" width="5" height="2" fill="#000080"/>'),
  /** The key shown beside a field of the primary key (small). */
  rowKey: svg('<circle cx="4.5" cy="8" r="3" fill="#ffe040" stroke="#000"/><path d="M7 8h8M12 8v3M14.5 8v2" stroke="#000" stroke-width="1.5" fill="none"/>'),
};
