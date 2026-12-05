// Toolbar and window icons of the Relationships window (original artwork, 16x16 grid; same style as src/shell/icons.ts).

const svg = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" shape-rendering="crispEdges">${body}</svg>`;

const BOX = (x: number, y: number) =>
  `<rect x="${x}.5" y="${y}.5" width="6" height="5" fill="#fff" stroke="#000"/><rect x="${x + 1}" y="${y + 1}" width="5" height="1" fill="#000080"/>`;

export const REL_ICONS = {
  window: svg(`${BOX(1, 2)}${BOX(9, 9)}<path d="M7 5h2v7" stroke="#000" fill="none"/>`),
  saveLayout: svg('<path d="M1.5 1.5h11l2 2v11h-13z" fill="#008080" stroke="#000"/><rect x="4" y="2" width="7" height="5" fill="#fff" stroke="#000"/>'
    + '<rect x="4" y="9" width="8" height="5" fill="#c0c0c0" stroke="#000"/><rect x="9" y="10" width="2" height="3" fill="#000"/>'),
  showTable: svg(`${BOX(1, 3)}${BOX(9, 3)}<path d="M8 11v4M6 13h4" stroke="#008000" stroke-width="2"/>`),
  showDirect: svg(`${BOX(1, 1)}${BOX(9, 8)}<path d="M7 4h2v7" stroke="#000" fill="none"/><path d="M2 13h5" stroke="#808080"/>`),
  showAll: svg(`${BOX(1, 1)}${BOX(9, 1)}${BOX(5, 9)}<path d="M7 4h2M4 7v2M12 7v2" stroke="#000"/>`),
  clear: svg(`${BOX(1, 3)}${BOX(9, 8)}<path d="M3 1l10 14" stroke="#c00000" stroke-width="2"/>`),
  delete: svg('<path d="M3 3l10 10M13 3L3 13" stroke="#c00000" stroke-width="2.5"/>'),
};
