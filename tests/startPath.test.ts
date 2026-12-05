import { describe, expect, it } from 'vitest';
import { fileUriToPath, startPath } from '../src/startPath';

describe('startPath', () => {
  it('takes a plain or quoted path from the command line', () => {
    expect(startPath('/home/me/a b.vdb', '')).toBe('/home/me/a b.vdb');
    expect(startPath('"C:\\My Files\\a.vdb"', '')).toBe('C:\\My Files\\a.vdb');
  });
  it('turns file URIs into paths', () => {
    expect(startPath('file:///home/me/a%20b.vdb', '')).toBe('/home/me/a b.vdb');
    expect(fileUriToPath('file:///C:/x/a.vdb')).toBe('C:/x/a.vdb');
    expect(fileUriToPath('file://localhost/tmp/a.vdb')).toBe('/tmp/a.vdb');
  });
  it('falls back to the URL hash, and to nothing', () => {
    expect(startPath('  ', '#/dev/x%20y.vdb')).toBe('/dev/x y.vdb');
    expect(startPath('', '')).toBe('');
  });
});
