/** The database to open at startup: a command-line argument (a path, possibly quoted, or a `file://` URI that Linux file
 * managers pass for `%u`/`%U` desktop entries) or, in the browser harness, the URL hash. */
export function startPath(commandLine: string, hash: string): string {
  const arg = commandLine.trim().replace(/^"(.*)"$/, '$1');
  const raw = arg || safeDecode(hash.replace(/^#/, ''));
  return fileUriToPath(raw);
}

function safeDecode(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

/** `file:///home/me/a%20b.vdb` -> `/home/me/a b.vdb`; `file:///C:/x/a.vdb` -> `C:/x/a.vdb`; anything else unchanged. */
export function fileUriToPath(s: string): string {
  const m = /^file:\/\/(?:localhost)?(\/.*)$/i.exec(s.trim());
  if (!m) return s;
  let p = safeDecode(m[1]);
  if (/^\/[A-Za-z]:[\\/]/.test(p)) p = p.slice(1);
  return p;
}
