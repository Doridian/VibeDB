// Relationships between tables, as the Relationships window shows and edits them.
//
// A relationship with Enforce Referential Integrity is a real SQLite FOREIGN KEY on the related ("many") table, with
// ON UPDATE / ON DELETE CASCADE for the cascade options, so every connection that has foreign keys on (the designer's,
// and programs through CurrentDb) enforces it. One without is only metadata: it still defines the default join for
// queries. Both kinds are listed together; vdb_meta keeps names, join types and the unenforced ones.

export interface RelationshipField {
  /** The field of the primary table (the "one" side). */
  field: string;
  /** The matching field of the related table. */
  foreignField: string;
}

export interface Relationship {
  /** Unique among relationships; the classic default is the two table names joined ("CustomersOrders"). */
  name: string;
  /** The primary table (whose fields are a primary key or unique index when integrity is enforced). */
  table: string;
  /** The related table (where the foreign key lives). */
  foreignTable: string;
  fields: RelationshipField[];
  enforce: boolean;
  cascadeUpdate: boolean;
  cascadeDelete: boolean;
  /** 1: only rows where both match; 2: all rows of `table`; 3: all rows of `foreignTable` (the join a query gets). */
  joinType: 1 | 2 | 3;
}

/** What the Edit Relationships dialog shows as Relationship Type. */
export type RelationshipKind = 'one-to-many' | 'one-to-one' | 'indeterminate';

/** Where the Relationships window shows each table's field list. */
export interface RelationshipLayout {
  tables: { name: string; /** The real table of a copy of a list (self-joins). */ table?: string; x: number; y: number; width: number; height: number }[];
}

/** What the Relationships window needs. Implemented by RelationshipStore (src/schema/relationships.ts). */
export interface RelationshipApi {
  /** Every relationship, enforced or not, sorted by name. */
  list(): Promise<Relationship[]>;
  /** One-to-many when only `table`'s side is unique, one-to-one when both are, indeterminate when `table`'s is not. */
  kind(r: Relationship): Promise<RelationshipKind>;
  /** Why `r` cannot be saved as it is (empty when it can): no unique index for enforcing, mismatched types, data that breaks it ... */
  problems(r: Relationship, originalName?: string): Promise<string[]>;
  /** Creates `r`, or replaces the relationship named `originalName`. Throws "n|message" errors like the rest of the store. */
  save(r: Relationship, originalName?: string): Promise<void>;
  remove(name: string): Promise<void>;
  /** A name not used yet, from the classic default (tables joined, then a number). */
  suggestName(table: string, foreignTable: string): Promise<string>;
  layout(): Promise<RelationshipLayout>;
  saveLayout(l: RelationshipLayout): Promise<void>;
}
