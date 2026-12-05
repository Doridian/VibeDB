import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import pkg from './package.json' with { type: 'json' };
import vbPkg from './vendor/vibebasic/package.json' with { type: 'json' };

/** VibeBasic's sources, imported as `@vb/...` (its own files keep their relative imports). */
export const vbSrc = fileURLToPath(new URL('./vendor/vibebasic/src', import.meta.url));

export default defineConfig({
  clearScreen: false,
  resolve: { alias: { '@vb': vbSrc } },
  // VibeBasic reads __APP_VERSION__ (About box, App.Major); VibeDB has its own.
  define: { __APP_VERSION__: JSON.stringify(vbPkg.version), __VIBEDB_VERSION__: JSON.stringify(pkg.version) },
  server: { port: 1430, strictPort: true, fs: { allow: ['.'] } },
});
