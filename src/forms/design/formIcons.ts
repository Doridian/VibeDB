// Toolbox and toolbar icons of Form Design (original artwork on the 16x16 grid, like src/shell/icons.ts).

import type { FormControlType } from '../formModel';

const svg = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" shape-rendering="crispEdges">${body}</svg>`;

export type Tool = 'pointer' | Exclude<FormControlType, 'Page'>;

/** The toolbox in its classic order (two columns). */
export const TOOLS: { tool: Tool; title: string; icon: string }[] = [
  { tool: 'pointer', title: 'Select Objects', icon: svg('<path d="M5 2v11l3-3 2 4 2-1-2-4h4z" fill="#fff" stroke="#000" shape-rendering="auto"/>') },
  { tool: 'Label', title: 'Label', icon: svg('<path d="M3 13L7 3h2l4 10M5 9.5h6" fill="none" stroke="#000" stroke-width="1.6" shape-rendering="auto"/>') },
  { tool: 'TextBox', title: 'Text Box', icon: svg('<rect x="1.5" y="4.5" width="13" height="8" fill="#fff" stroke="#000"/><path d="M4 6.5h1M4 10.5h1M4.5 6.5v4" stroke="#000"/><path d="M7 7l1.5 3L10 7" fill="none" stroke="#000080" shape-rendering="auto"/>') },
  { tool: 'OptionGroup', title: 'Option Group', icon: svg('<rect x="1.5" y="3.5" width="13" height="11" fill="none" stroke="#808080"/><rect x="3" y="2" width="6" height="3" fill="#c0c0c0"/><path d="M3.5 3.5h5" stroke="#000"/><circle cx="5" cy="8" r="1.5" fill="#000"/><circle cx="5" cy="12" r="1.5" fill="none" stroke="#000"/><path d="M8 8h4M8 12h4" stroke="#000"/>') },
  { tool: 'ToggleButton', title: 'Toggle Button', icon: svg('<rect x="2" y="3" width="12" height="10" fill="#c0c0c0"/><path d="M2.5 12.5v-9h11" stroke="#808080" fill="none"/><path d="M2.5 12.5h11v-9" stroke="#fff" fill="none"/><path d="M5 6h6M8 6v5" stroke="#000"/>') },
  { tool: 'OptionButton', title: 'Option Button', icon: svg('<circle cx="8" cy="8" r="5.5" fill="#fff" stroke="#808080" shape-rendering="auto"/><circle cx="8" cy="8" r="2" fill="#000" shape-rendering="auto"/>') },
  { tool: 'CheckBox', title: 'Check Box', icon: svg('<rect x="2.5" y="2.5" width="11" height="11" fill="#fff" stroke="#808080"/><path d="M5 8l2 2 4-5" fill="none" stroke="#000" stroke-width="2" shape-rendering="auto"/>') },
  { tool: 'ComboBox', title: 'Combo Box', icon: svg('<rect x="1.5" y="4.5" width="13" height="8" fill="#fff" stroke="#000"/><rect x="9" y="5" width="5" height="7" fill="#c0c0c0"/><path d="M10 7.5h3l-1.5 2z" fill="#000"/><path d="M3 8.5h4" stroke="#000080"/>') },
  { tool: 'ListBox', title: 'List Box', icon: svg('<rect x="1.5" y="1.5" width="13" height="13" fill="#fff" stroke="#000"/><path d="M3 4.5h7M3 10.5h7M3 13h7" stroke="#000"/><rect x="2" y="6" width="9" height="3" fill="#000080"/><rect x="11" y="2" width="3" height="12" fill="#c0c0c0"/>') },
  { tool: 'CommandButton', title: 'Command Button', icon: svg('<rect x="1" y="4" width="14" height="8" fill="#c0c0c0"/><path d="M1.5 11.5v-7h13" stroke="#fff" fill="none"/><path d="M1.5 11.5h13v-7" stroke="#000" fill="none"/><path d="M4 8h8" stroke="#000"/>') },
  { tool: 'Image', title: 'Image', icon: svg('<rect x="1.5" y="2.5" width="13" height="11" fill="#fff" stroke="#000"/><path d="M2 13l4-5 3 3 2-2 3 4z" fill="#008000"/><circle cx="11" cy="5.5" r="1.5" fill="#ff0"/>') },
  { tool: 'Line', title: 'Line', icon: svg('<path d="M2 14L14 2" stroke="#000" stroke-width="1.5" shape-rendering="auto"/>') },
  { tool: 'Rectangle', title: 'Rectangle', icon: svg('<rect x="2.5" y="3.5" width="11" height="9" fill="none" stroke="#000"/>') },
  { tool: 'PageBreak', title: 'Page Break', icon: svg('<rect x="3.5" y="1.5" width="9" height="5" fill="#fff" stroke="#000"/><rect x="3.5" y="9.5" width="9" height="5" fill="#fff" stroke="#000"/><path d="M1 8h2M5 8h2M9 8h2M13 8h2" stroke="#000"/>') },
  { tool: 'TabControl', title: 'Tab Control', icon: svg('<path d="M1.5 14.5v-10h4v-2h4v2h5v10z" fill="#c0c0c0" stroke="#000"/><path d="M6 4.5h3" stroke="#c0c0c0"/>') },
  { tool: 'Subform', title: 'Subform/Subreport', icon: svg('<rect x="1.5" y="1.5" width="13" height="13" fill="#c0c0c0" stroke="#000"/><rect x="4.5" y="5.5" width="8" height="7" fill="#fff" stroke="#000"/><path d="M6 8h5M6 10h5" stroke="#808080"/>') },
];

export const FD_ICONS = {
  preview: svg('<rect x="2.5" y="1.5" width="9" height="12" fill="#fff" stroke="#000"/><path d="M4 4h5M4 6h5M4 8h3" stroke="#808080"/><circle cx="10" cy="10" r="2.5" fill="#c0e0ff" stroke="#000" shape-rendering="auto"/><path d="M12 12l2.5 2.5" stroke="#000" stroke-width="1.5"/>'),
  window: svg('<rect x="1.5" y="1.5" width="13" height="13" fill="#c0c0c0" stroke="#000"/><rect x="2" y="2" width="12" height="2" fill="#000080"/><rect x="6.5" y="6.5" width="6" height="2" fill="#fff" stroke="#000"/><rect x="6.5" y="10.5" width="6" height="2" fill="#fff" stroke="#000"/><path d="M3 7.5h2M3 11.5h2" stroke="#000"/>'),
  formView: svg('<rect x="1.5" y="1.5" width="13" height="13" fill="#c0c0c0" stroke="#000"/><rect x="6.5" y="4.5" width="6" height="2" fill="#fff" stroke="#000"/><rect x="6.5" y="9.5" width="6" height="2" fill="#fff" stroke="#000"/><path d="M3 5.5h2M3 10.5h2" stroke="#000"/>'),
  fieldList: svg('<rect x="2.5" y="1.5" width="11" height="13" fill="#fff" stroke="#000"/><rect x="3" y="2" width="10" height="2" fill="#000080"/><path d="M4 6.5h8M4 9h8M4 11.5h8" stroke="#000"/>'),
  toolbox: svg('<rect x="2.5" y="1.5" width="11" height="13" fill="#c0c0c0" stroke="#000"/><path d="M8 1.5v13M2.5 6h11M2.5 10.5h11" stroke="#808080"/><path d="M4 3l1 2 1-2" fill="none" stroke="#000"/>'),
  code: svg('<rect x="1.5" y="1.5" width="13" height="13" fill="#fff" stroke="#000"/><path d="M4 5h4M6 8h6M6 10.5h5M4 13h3" stroke="#000080"/>'),
  properties: svg('<rect x="1.5" y="1.5" width="13" height="13" fill="#fff" stroke="#000"/><path d="M3 4h3M3 8h3M3 12h3" stroke="#000"/><path d="M8 4h5M8 8h5M8 12h5" stroke="#808080"/><path d="M7.5 2v12" stroke="#808080"/>'),
  undo: svg('<path d="M4 6h6a3 3 0 0 1 0 6H6" fill="none" stroke="#000080" stroke-width="2" shape-rendering="auto"/><path d="M1 6l4-4v8z" fill="#000080"/>'),
  cut: svg('<path d="M5 2l5 9M11 2L6 11" stroke="#000" shape-rendering="auto"/><circle cx="5" cy="12.5" r="2" fill="none" stroke="#000080" shape-rendering="auto"/><circle cx="11" cy="12.5" r="2" fill="none" stroke="#000080" shape-rendering="auto"/>'),
  copy: svg('<rect x="1.5" y="1.5" width="8" height="9" fill="#fff" stroke="#000"/><rect x="6.5" y="5.5" width="8" height="9" fill="#fff" stroke="#000"/><path d="M8 8h5M8 10h5M8 12h5" stroke="#808080"/>'),
  paste: svg('<rect x="2.5" y="2.5" width="9" height="12" fill="#c08040" stroke="#000"/><rect x="5" y="1" width="4" height="3" fill="#c0c0c0" stroke="#000"/><rect x="7.5" y="6.5" width="7" height="8" fill="#fff" stroke="#000"/>'),
  build: svg('<path d="M3 13l6-6" stroke="#000" stroke-width="2" shape-rendering="auto"/><path d="M9 3l1.2 2.3L12.5 6l-2.3 1.2L9 9.5 7.8 7.2 5.5 6l2.3-.7z" fill="#ff0" stroke="#000" shape-rendering="auto"/>'),
  bold: svg('<path d="M4 2.5h5a2.5 2.5 0 0 1 0 5H4zM4 7.5h5.5a3 3 0 0 1 0 6H4z" fill="none" stroke="#000" stroke-width="2"/>'),
  italic: svg('<path d="M7 2.5h5M4 13.5h5M9.5 2.5l-3 11" stroke="#000" stroke-width="1.5" shape-rendering="auto"/>'),
  underline: svg('<path d="M4.5 2v6a3.5 3.5 0 0 0 7 0V2" fill="none" stroke="#000" stroke-width="1.5"/><path d="M3 14.5h10" stroke="#000"/>'),
  alignLeft: svg('<path d="M2 3h12M2 6h8M2 9h12M2 12h8" stroke="#000"/>'),
  alignCenter: svg('<path d="M2 3h12M4 6h8M2 9h12M4 12h8" stroke="#000"/>'),
  alignRight: svg('<path d="M2 3h12M6 6h8M2 9h12M6 12h8" stroke="#000"/>'),
  autoForm: svg('<rect x="1.5" y="1.5" width="11" height="13" fill="#c0c0c0" stroke="#000"/><rect x="5.5" y="4.5" width="5" height="2" fill="#fff" stroke="#000"/><rect x="5.5" y="9.5" width="5" height="2" fill="#fff" stroke="#000"/><path d="M12 9l1.2 2.3L15.5 12l-2.3 1.2L12 15.5l-1.2-2.3L8.5 12l2.3-.7z" fill="#ff0" stroke="#000" shape-rendering="auto"/>'),
};
