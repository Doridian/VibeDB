// An in-memory QueryApi for window tests: sources and fields as given, saved queries kept in a map.

import type { QueryApi, QuerySource, QueryType, SavedQuery, SourceField } from '../../src/query/queryTypes';

export class FakeQueryApi implements QueryApi {
  sourceList: QuerySource[] = [];
  fieldMap: Record<string, SourceField[]> = {};
  queries = new Map<string, SavedQuery>();
  saves: { q: SavedQuery; original?: string }[] = [];
  /** What check() answers; the test changes it. */
  problem: string | null = null;
  checked: string[] = [];

  async sources(): Promise<QuerySource[]> { return [...this.sourceList, ...[...this.queries.keys()].filter(n => !this.sourceList.some(s => s.name === n)).map(name => ({ name, kind: 'query' as const }))]; }
  async fields(source: string): Promise<SourceField[]> { return this.fieldMap[source] ?? []; }
  async get(name: string): Promise<SavedQuery | null> { return this.queries.get(name) ?? null; }
  async save(q: SavedQuery, original?: string): Promise<void> {
    this.saves.push({ q, original });
    if (original) this.queries.delete(original);
    this.queries.set(q.name, q);
  }
  async check(sql: string): Promise<string | null> { this.checked.push(sql); return this.problem; }
  typeOf(sql: string): QueryType {
    const w = sql.trim().split(/\s+/)[0].toUpperCase();
    return w === 'TRANSFORM' ? 'crosstab' : w === 'UPDATE' ? 'update' : w === 'INSERT' ? 'append' : w === 'DELETE' ? 'delete' : /\bINTO\b/i.test(sql) ? 'maketable' : 'select';
  }
}
