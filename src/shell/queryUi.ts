// The dialogs a running query needs (Enter Parameter Value, the action-query confirmations) and its result windows.

import { h } from '@vb/ui98/dom';
import { messageBox98, showDialog98, vbYes } from '@vb/ui98/dialogs';
import type { DbValue } from '../backend/vdbApi';
import type { VdbFile } from '../db/vdbFile';
import type { SchemaStore } from '../schema/schemaStore';
import { openDatasheet, type Datasheet } from '../datasheet/datasheet';
import type { RunUi } from '../query/queryRunner';
import type { ColumnLooks } from '../query/resultColumns';

const APP = 'VibeDB';

/** "Enter Parameter Value": the parameter's name above a text box; null when cancelled. */
export async function askParameter(doc: Document, name: string): Promise<string | null> {
  const input = h('input', { type: 'text', class: 'dlg98-input', 'data-autofocus': '' }) as HTMLInputElement;
  const content = h('div', { class: 'vdb-param' }, h('div', {}, name), input);
  const v = await showDialog98(doc, {
    title: 'Enter Parameter Value', content,
    buttons: [{ label: 'OK', value: 'ok', default: true }, { label: 'Cancel', value: 'cancel', cancel: true }],
  });
  return v === 'ok' ? input.value : null;
}

/** The RunUi of the main window: dialogs, and result datasheets added to `windows` (closed with the database). */
export function shellRunUi(o: {
  doc: Document; mdiHost: HTMLElement; vdb: VdbFile; schema: SchemaStore; windows: Set<Datasheet>; offset(): number; onError(e: unknown): void;
}): RunUi {
  return {
    askParameter: name => askParameter(o.doc, name),
    confirm: async message => (await messageBox98(o.doc, { prompt: message, title: APP, buttons: 4 + 48 })) === vbYes,
    showResults: async (title: string, sql: string, params: DbValue[], columns?: ColumnLooks) => {
      const ds = await openDatasheet({
        mdiHost: o.mdiHost, vdb: o.vdb, schema: o.schema, source: { title, sql, params, columns }, offset: o.offset(), onError: o.onError,
      });
      o.windows.add(ds);
      const prev = ds.win.onClose;
      ds.win.onClose = () => {
        const ok = prev ? prev() : true;
        if (ok !== false) o.windows.delete(ds);
        return ok;
      };
    },
  };
}
