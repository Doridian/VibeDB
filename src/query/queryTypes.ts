// Saved queries: Jet-style SQL as the user writes it (or the Query Design view generates it), stored in vdb_objects
// (kind 'query'). The SQL is translated to SQLite when it runs (src/query/jetSql.ts). A select query without
// parameters is also kept as a SQLite VIEW of the same name, so programs and other queries can read it like a table.

import type { DataType } from '../schema/types';

export type QueryType = 'select' | 'crosstab' | 'maketable' | 'update' | 'append' | 'delete' | 'union';

export interface SavedQuery {
  name: string;
  /** Jet SQL ("SELECT Customers.Name FROM Customers WHERE City Like 'B*' ORDER BY Name;"). */
  sql: string;
  /** The Query Design view's own state (field list positions, grid columns ...), opaque to the store. Absent when
   *  the query was written in SQL view in a way the grid cannot show. */
  design?: unknown;
}

/** A table or saved query that a query can read from. */
export interface QuerySource { name: string; kind: 'table' | 'query' }

/** A column of a source: its name and, for table fields, its data type. */
export interface SourceField { name: string; type?: DataType; primaryKey?: boolean }

/** What the Query Design view needs from the database. Implemented by QueryStore (src/query/queryStore.ts). */
export interface QueryApi {
  /** Tables and saved queries, sorted by name. */
  sources(): Promise<QuerySource[]>;
  /** The columns of a table or saved query (for a query: what it returns). */
  fields(source: string): Promise<SourceField[]>;
  get(name: string): Promise<SavedQuery | null>;
  /** Saves (and, for `originalName`, renames). Throws "n|message" when the SQL cannot be read. */
  save(q: SavedQuery, originalName?: string): Promise<void>;
  /** Why `sql` cannot run as written (a syntax error, an unknown table or field ...), or null. */
  check(sql: string): Promise<string | null>;
  /** The type of query `sql` is. */
  typeOf(sql: string): QueryType;
}
