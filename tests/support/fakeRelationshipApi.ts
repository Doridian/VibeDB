// An in-memory RelationshipApi for window tests: records what the window asks for, and fails problems() on demand.

import type { Relationship, RelationshipApi, RelationshipKind, RelationshipLayout } from '../../src/schema/relationshipTypes';

export class FakeRelationshipApi implements RelationshipApi {
  rels: Relationship[] = [];
  layoutData: RelationshipLayout = { tables: [] };
  /** What problems() returns; the test changes it. */
  problemList: string[] = [];
  saved: { r: Relationship; original?: string }[] = [];
  removed: string[] = [];
  layoutSaves: RelationshipLayout[] = [];
  kindResult: RelationshipKind = 'one-to-many';

  async list(): Promise<Relationship[]> { return this.rels.map(r => ({ ...r })); }
  async kind(): Promise<RelationshipKind> { return this.kindResult; }
  async problems(): Promise<string[]> { return this.problemList; }
  async save(r: Relationship, original?: string): Promise<void> {
    this.saved.push({ r, original });
    this.rels = this.rels.filter(x => x.name !== (original ?? r.name));
    this.rels.push(r);
  }
  async remove(name: string): Promise<void> {
    this.removed.push(name);
    this.rels = this.rels.filter(r => r.name !== name);
  }
  async suggestName(table: string, foreignTable: string): Promise<string> { return `${table}${foreignTable}`; }
  async layout(): Promise<RelationshipLayout> { return this.layoutData; }
  async saveLayout(l: RelationshipLayout): Promise<void> { this.layoutSaves.push(l); }
}
