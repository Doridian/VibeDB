import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (p: string): string => readFileSync(resolve(process.cwd(), p), 'utf8');

describe('one version', () => {
  const pkg = JSON.parse(read('package.json')).version as string;
  it('tauri.conf.json follows package.json', () => {
    expect(JSON.parse(read('src-tauri/tauri.conf.json')).version).toBe('../package.json');
  });
  it('Cargo.toml, Cargo.lock and package-lock.json match package.json', () => {
    expect(/^version = "([^"]+)"/m.exec(read('src-tauri/Cargo.toml'))?.[1]).toBe(pkg);
    expect(read('src-tauri/Cargo.lock')).toContain(`name = "vibedb"\nversion = "${pkg}"`);
    expect(JSON.parse(read('package-lock.json')).version).toBe(pkg);
  });
});
