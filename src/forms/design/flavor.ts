// What makes the design window a Form Design or a Report Design window: the stored object (parse / serialize / blank),
// its sections (ids, captions, the object part of their procedure names), the property sheet's definitions, the event
// signatures, and the header/footer pairs of the View menu. Form Design uses FORM_FLAVOR; Report Design passes its own
// (src/reports/design/reportFlavor.ts) and works on a ReportDef seen as a FormDef (same controls, sections by id).

import {
  SECTION_CAPTION, SECTION_ORDER, newForm, parseForm, serializeForm, type FormControl, type FormControlType, type FormDef,
  type SectionKind,
} from '../formModel';
import { EVENT_SIGNATURES, SECTION_OBJECT } from './eventProcs';
import { propDefs, readProp, writeProp, type PropDef, type Target } from './propertyDefs';

export interface DesignFlavor {
  /** 'Form' or 'Report': titles, prompts, the property sheet's heading. */
  noun: 'Form' | 'Report';
  parse(json: string): FormDef;
  serialize(def: FormDef): string;
  blank(): FormDef;
  /** Every section id in display order (disabled ones are skipped by the window). */
  sectionIds(def: FormDef): string[];
  sectionCaption(def: FormDef, id: string): string;
  /** The object part of a section's procedure names (Detail, PageHeaderSection, GroupHeader0 ...). */
  sectionObject(def: FormDef, id: string): string;
  propDefs(def: FormDef, t: Target): PropDef[];
  readProp(def: FormDef, t: Target, d: PropDef): string;
  writeProp(def: FormDef, t: Target, d: PropDef, text: string): string | null;
  eventSignature(eventProp: string): { event: string; params: string } | undefined;
  /** Header/footer pairs switched together from the View menu. */
  sectionPairs: { label: string; ids: [string, string] }[];
  /** A new control (drawn, dropped, pasted) gets the flavor's look. */
  decorate?(c: FormControl): void;
  /** The event the Build button opens for the object (null: the module). */
  defaultEvent(t: Target, type?: FormControlType): string | null;
  /** Tab Order, tab pages: forms only. */
  tabOrder: boolean;
}

export const FORM_FLAVOR: DesignFlavor = {
  noun: 'Form',
  parse: parseForm,
  serialize: serializeForm,
  blank: newForm,
  sectionIds: () => [...SECTION_ORDER],
  sectionCaption: (_d, id) => SECTION_CAPTION[id as SectionKind] ?? id,
  sectionObject: (_d, id) => SECTION_OBJECT[id as SectionKind] ?? id,
  propDefs, readProp, writeProp,
  eventSignature: e => EVENT_SIGNATURES[e],
  sectionPairs: [
    { label: 'Pa&ge Header/Footer', ids: ['pageHeader', 'pageFooter'] },
    { label: 'Form &Header/Footer', ids: ['formHeader', 'formFooter'] },
  ],
  defaultEvent: (t, type) => {
    if (t.kind === 'form') return 'OnLoad';
    if (t.kind !== 'controls' || !type) return null;
    if (type === 'CommandButton' || type === 'Label' || type === 'Image') return 'OnClick';
    return ['TextBox', 'ComboBox', 'ListBox', 'CheckBox', 'OptionButton', 'ToggleButton', 'OptionGroup'].includes(type) ? 'AfterUpdate' : null;
  },
  tabOrder: true,
};
