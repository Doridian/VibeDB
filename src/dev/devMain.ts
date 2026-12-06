// Browser dev harness entry (dev.html): the real Shell on an in-browser SQLite (sql.js) instead of the Tauri commands, so the
// UI can be driven with Playwright. `dev.html?sample` first creates /dev/sample.vdb; `dev.html#/dev/x.vdb` opens a file at start.
import { applyPlatform } from '@vb/boot';
import { blockBrowserKeys } from '@vb/browserKeys';
import { watchFontScale } from '@vb/ui98/fontScale';
import { vdbApiOver } from '../backend/vdbApi';
import { VdbFile } from '../db/vdbFile';
import { createVibeTraders } from '../demo/vibeTraders';
import { createFakeAiBackend } from '../ai/fakeAi';
import { Shell } from '../shell/shell';
import { createDevBackend } from './devBackend';
import { SqlJsDb, SqlJsStore } from './sqljsDb';
import { loadSqlJs } from './sqljsLoader';

watchFontScale();
blockBrowserKeys(window);

export const SAMPLE_PATH = '/dev/sample.vdb';
export const DEMO_PATH = '/dev/demo.vdb';

const MODULE1 = `Option Explicit

Sub Main()
    Dim rs As Object
    Set rs = CurrentDb.OpenRecordset("SELECT Name, City FROM Customers ORDER BY Name")
    Do Until rs.EOF
        Debug.Print rs!Name, rs!City
        rs.MoveNext
    Loop
    MsgBox "Done listing customers"
End Sub
`;

/** (Re)creates the sample database: Customers, Orders and Module1. */
async function createSample(api: ReturnType<typeof vdbApiOver>): Promise<void> {
  SqlJsStore.current.deleteFile(SAMPLE_PATH);
  const vdb = await VdbFile.open(api, SAMPLE_PATH);
  const run = (sql: string, params: (string | number | null)[] = []) => vdb.execute(sql, params);
  await run('CREATE TABLE Customers (ID INTEGER PRIMARY KEY, Name TEXT, City TEXT)');
  await run('CREATE TABLE Orders (ID INTEGER PRIMARY KEY, CustomerID INTEGER, Amount REAL, OrderDate TEXT)');
  const names = ['Ada Lovelace', 'Grace Hopper', 'Alan Turing', 'Linus Torvalds', 'Margaret Hamilton', 'Dennis Ritchie', 'Barbara Liskov', 'Ken Thompson', 'Edsger Dijkstra', 'Donald Knuth'];
  const cities = ['London', 'New York', 'Manchester', 'Helsinki', 'Boston', 'Newark', 'Los Angeles', 'New Orleans', 'Nuenen', 'Milwaukee'];
  for (let i = 0; i < 10; i++) {
    await run('INSERT INTO Customers (Name, City) VALUES (?, ?)', [names[i]!, cities[i]!]);
    await run('INSERT INTO Orders (CustomerID, Amount, OrderDate) VALUES (?, ?, ?)',
      [(i % 10) + 1, Math.round((19.99 + i * 37.5) * 100) / 100, `1998-${String((i % 12) + 1).padStart(2, '0')}-${String(i + 10)}`]);
  }
  await vdb.saveObject('module', 'Module1', MODULE1);
  await vdb.close();
}

/** (Re)creates /dev/demo.vdb: the Vibe Traders sample database. */
async function createDemo(api: ReturnType<typeof vdbApiOver>): Promise<void> {
  SqlJsStore.current.deleteFile(DEMO_PATH);
  const vdb = await VdbFile.open(api, DEMO_PATH);
  await createVibeTraders(vdb);
  await vdb.close();
}

async function main(): Promise<void> {
  const SQL = await loadSqlJs();
  await SqlJsStore.init(SQL);
  const real = createDevBackend();
  // dev.html?fakeai: canned AI answers instead of a server (no network)
  const backend = new URLSearchParams(location.search).has('fakeai') ? createFakeAiBackend(real, undefined, 10).backend : real;
  const api = vdbApiOver(new SqlJsDb());
  await applyPlatform(backend);
  if (new URLSearchParams(location.search).has('sample')) await createSample(api);
  if (new URLSearchParams(location.search).has('demo')) await createDemo(api);
  const root = document.getElementById('app') ?? document.body;
  const shell = new Shell(root, backend, api);
  (window as unknown as { __shell: Shell }).__shell = shell;   // for Playwright
  backend.onQuitRequested(() => { void shell.closeDatabase().then(ok => (ok ? backend.quitApp() : undefined)); });
  await backend.showMainWindow();
  const start = decodeURIComponent(location.hash.slice(1));
  // ?noStartup (or ?shift) opens the database as if Shift were held: the startup options are skipped
  const bypassStartup = new URLSearchParams(location.search).has('noStartup') || new URLSearchParams(location.search).has('shift');
  if (start) await shell.openPath(start, { bypassStartup });
  else if (new URLSearchParams(location.search).has('demo')) await shell.openPath(DEMO_PATH, { bypassStartup });
  else if (new URLSearchParams(location.search).has('sample')) await shell.openPath(SAMPLE_PATH, { bypassStartup });
}

void main();
