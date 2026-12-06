// The database's startup options (Tools > Startup...), kept as one JSON value under the key 'startup' in vdb_meta.
// The shell applies them when the database opens, unless Shift is held (or the harness says so): then the database opens
// the plain way and nothing here is changed.

import type { VdbFile } from '../db/vdbFile';

export interface StartupOptions {
  /** The main window's title ('' = the usual "VibeDB - <file>"). */
  appTitle: string;
  /** A form that opens when the database does ('' = none). */
  displayForm: string;
  /** Show the Database Window. */
  showDatabaseWindow: boolean;
  showStatusBar: boolean;
  /** Off: the Insert, Tools, Run and Debug menus are hidden (the design menus). */
  allowFullMenus: boolean;
  /** Off: the toolbar is hidden. */
  allowBuiltInToolbars: boolean;
  /** Off: the right-click shortcut menus of datasheets and forms do not open. */
  allowShortcutMenus: boolean;
  /** Off: F11 (and the Window menu) cannot bring the Database Window back. */
  allowSpecialKeys: boolean;
}

export const DEFAULT_STARTUP: StartupOptions = {
  appTitle: '', displayForm: '', showDatabaseWindow: true, showStatusBar: true,
  allowFullMenus: true, allowBuiltInToolbars: true, allowShortcutMenus: true, allowSpecialKeys: true,
};

const KEY = 'startup';

/** The stored options (defaults for what is missing or unreadable). */
export async function loadStartup(vdb: VdbFile): Promise<StartupOptions> {
  try {
    const r = await vdb.query('SELECT value FROM vdb_meta WHERE key = ?', [KEY]);
    if (!r.rows.length) return { ...DEFAULT_STARTUP };
    const raw = JSON.parse(String(r.rows[0][0])) as Partial<StartupOptions>;
    const out = { ...DEFAULT_STARTUP };
    for (const k of Object.keys(DEFAULT_STARTUP) as (keyof StartupOptions)[]) {
      if (typeof raw[k] === typeof DEFAULT_STARTUP[k]) (out as Record<string, unknown>)[k] = raw[k];
    }
    return out;
  } catch {
    return { ...DEFAULT_STARTUP };
  }
}

export async function saveStartup(vdb: VdbFile, o: StartupOptions): Promise<void> {
  await vdb.execute('INSERT INTO vdb_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [KEY, JSON.stringify(o)]);
}

/** Do the options differ from a plain database (is there anything to apply)? */
export function isCustom(o: StartupOptions): boolean {
  return (Object.keys(DEFAULT_STARTUP) as (keyof StartupOptions)[]).some(k => o[k] !== DEFAULT_STARTUP[k]);
}
