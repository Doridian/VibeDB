// Reading text files through the Backend: bytes in, UTF-8 (BOM allowed) or else Windows-1252, as a file from a
// spreadsheet or an old Windows program usually is.

import type { Backend } from '@vb/backend/backend';

/** Decodes `bytes` as UTF-8 when they are valid UTF-8, else as Windows-1252. */
export function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

export async function readText(backend: Pick<Backend, 'readBinaryFile'>, path: string): Promise<string> {
  return decodeText(await backend.readBinaryFile(path));
}
