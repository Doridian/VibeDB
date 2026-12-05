import { getBackend } from '@vb/backend/backend';
import { applyPlatform } from '@vb/boot';
import { blockBrowserKeys } from '@vb/browserKeys';
import { watchFontScale } from '@vb/ui98/fontScale';
import { TauriVdbApi } from './backend/vdbApi';
import { Shell } from './shell/shell';

watchFontScale();
blockBrowserKeys(window);

async function main(): Promise<void> {
  const backend = getBackend();
  await applyPlatform(backend);
  const root = document.getElementById('app') ?? document.body;
  if (backend.kind !== 'tauri') {
    root.textContent = 'VibeDB needs its desktop app: run `npm run tauri dev`.';
    return;
  }
  const shell = new Shell(root, backend, new TauriVdbApi());
  backend.onQuitRequested(() => { void shell.closeDatabase().then(ok => (ok ? backend.quitApp() : undefined)); });
  await backend.showMainWindow();
  // `vibedb <file.vdb>` (the arguments joined with spaces, so a path with spaces works unquoted) or a path in the URL hash
  const arg = (await backend.commandLine?.().catch(() => '') ?? '').trim().replace(/^"(.*)"$/, '$1');
  const start = arg || decodeURIComponent(location.hash.slice(1));
  if (start) await shell.openPath(start);
}

void main();
