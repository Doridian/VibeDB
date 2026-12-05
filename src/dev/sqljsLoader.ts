// Loads sql.js in the browser (under Vite the wasm file is served by URL).
import initSqlJs, { type SqlJsStatic } from 'sql.js';
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url';

export const loadSqlJs = (): Promise<SqlJsStatic> => initSqlJs({ locateFile: () => wasmUrl });
