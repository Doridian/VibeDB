// File > Recent Files: the last databases opened, newest first, kept in this machine's localStorage (a convenience only:
// an unavailable storage just means an empty list).

const KEY = 'vibedb.recentFiles';
const MAX = 4;

export class RecentFiles {
  list(): string[] {
    try {
      const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, MAX) : [];
    } catch {
      return [];
    }
  }

  add(path: string): void { this.store([path, ...this.list().filter(p => p !== path)]); }
  remove(path: string): void { this.store(this.list().filter(p => p !== path)); }

  private store(paths: string[]): void {
    try { localStorage.setItem(KEY, JSON.stringify(paths.slice(0, MAX))); } catch { /* storage unavailable */ }
  }
}
