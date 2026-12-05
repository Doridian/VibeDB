// The Backend of the browser dev harness (dev.html): VibeBasic's BrowserBackend with databases on sql.js and a Win98-style
// file prompt (a list of the in-memory files plus a name field) in place of the native Open / Save dialogs.
import { BrowserBackend } from '@vb/backend/browserBackend';
import type { Backend, FileFilter } from '@vb/backend/backend';
import { showDialog98 } from '@vb/ui98/dialogs';
import { h } from '@vb/ui98/dom';
import { SqlJsDb, SqlJsStore } from './sqljsDb';

/** A pick-a-file prompt: a file name typed or picked from the in-memory files; null when cancelled. */
async function pickFile(store: SqlJsStore, title: string, filters: FileFilter[], initial: string): Promise<string | null> {
  const exts = filters.flatMap(f => f.extensions).map(x => x.toLowerCase());
  const files = store.listFiles().filter(p => exts.length === 0 || exts.includes(p.split('.').pop()!.toLowerCase()));
  const input = h('input', { type: 'text', class: 'dlg98-input', value: initial, 'data-autofocus': '', 'data-testid': 'dev-file-name', style: 'width:100%;box-sizing:border-box' });
  const list = h('select', { size: 6, style: 'width:100%;margin-top:6px', 'data-testid': 'dev-file-list' },
    ...files.map(p => h('option', { value: p }, p)));
  list.addEventListener('change', () => { input.value = list.value; });
  const content = h('div', { style: 'min-width:300px' },
    h('div', { class: 'dlg98-text' }, "File name (in the browser's in-memory store):"), input, list);
  const v = await showDialog98(document, {
    title, content,
    buttons: [{ label: 'OK', value: 'ok', default: true }, { label: 'Cancel', value: 'cancel', cancel: true }],
  });
  const name = input.value.trim();
  return v === 'ok' && name ? name : null;
}

/** BrowserBackend's methods are overridden on the instance (its db* signatures take no arguments, so a subclass would not typecheck). */
export function createDevBackend(store: SqlJsStore = SqlJsStore.current): Backend {
  const sql = new SqlJsDb(store);
  const overrides: Partial<Backend> = {
    dbOpen: path => sql.dbOpen(path),
    dbQuery: (id, q, params) => sql.dbQuery(id, q, params),
    dbExecute: (id, q, params) => sql.dbExecute(id, q, params),
    dbClose: id => sql.dbClose(id),
    dbReset: () => sql.dbReset(),
    dbBeginTrans: id => sql.dbBeginTrans(id),
    dbCommitTrans: id => sql.dbCommitTrans(id),
    dbRollbackTrans: id => sql.dbRollbackTrans(id),
    showOpenDialog: (filters, title) => pickFile(store, title || 'Open', filters, store.listFiles()[0] ?? '/dev/'),
    showSaveDialog: (filters, title, _initDir, defaultName = '') => {
      const taken = new Set(store.listFiles());
      const dot = defaultName.lastIndexOf('.');
      const [base, ext] = dot < 0 ? [defaultName, ''] : [defaultName.slice(0, dot), defaultName.slice(dot)];
      let name = defaultName;
      for (let i = 1; taken.has(`/dev/${name}`); i++) name = `${base.replace(/\d+$/, '')}${i + 1}${ext}`;
      return pickFile(store, title || 'Save as', filters, `/dev/${name}`);
    },
    quitApp: async () => { location.reload(); },
  };
  return Object.assign(new BrowserBackend() as Backend, overrides);
}
