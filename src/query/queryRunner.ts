// Running a query the way the classic desktop database does: "Enter Parameter Value" for each parameter, a datasheet for
// select and crosstab queries, and for action queries the count of rows it will change with a chance to say No (the
// statement runs in a transaction that is rolled back on No).

import type { DbValue } from '../backend/vdbApi';
import type { VdbFile } from '../db/vdbFile';
import type { SchemaStore } from '../schema/schemaStore';
import { paramValue, type QueryStore } from './queryStore';
import { resultColumns, type ColumnLooks } from './resultColumns';

export interface RunUi {
  /** "Enter Parameter Value" for `name`; null when cancelled. */
  askParameter(name: string): Promise<string | null>;
  /** A Yes/No question; true for Yes. */
  confirm(message: string): Promise<boolean>;
  /** A datasheet of a SELECT's rows. */
  showResults(title: string, sql: string, params: DbValue[], columns?: ColumnLooks): Promise<void>;
}

export type RunOutcome = 'shown' | 'done' | 'cancelled';

const quote = (s: string) => `"${s.replace(/"/g, '""')}"`;
const plural = (n: number) => `${n} row${n === 1 ? '' : 's'}`;
const NO_UNDO = "Once you click Yes, you can't use the Undo command to reverse the changes.";

/** A value as a SQL literal (crosstab column headings). */
function sqlLiteral(v: DbValue): string {
  if (v === null) return 'NULL';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'string') return `'${v.replace(/'/g, "''")}'`;
  return 'NULL';
}

class Cancelled extends Error {}

export async function runQuery(
  o: { vdb: VdbFile; schema: SchemaStore; queries: QueryStore },
  jet: string, title: string, ui: RunUi,
): Promise<RunOutcome> {
  const { translation: t, params } = await o.queries.prepare(jet);
  const values: DbValue[] = [];
  for (const p of params) {
    const text = await ui.askParameter(p);
    if (text === null) return 'cancelled';
    values.push(paramValue(text));
  }
  switch (t.kind) {
    case 'select': case 'union':
      await ui.showResults(title, t.sql, values, await resultColumns(jet, o.schema, o.queries));
      return 'shown';
    case 'crosstab': {
      const plan = t.crosstab!;
      let headings = plan.fixed;
      if (!headings) headings = (await o.vdb.query(plan.valuesSql!, values)).rows.map(r => sqlLiteral(r[0]));
      await ui.showResults(title, plan.build(headings.length ? headings : ['NULL']), values, await resultColumns(jet, o.schema, o.queries));
      return 'shown';
    }
    case 'maketable': return makeTable(o, t.target!, t.sql, values, ui);
    default: return actionQuery(o.vdb, t.kind, t.sql, values, ui);
  }
}

async function makeTable(o: { vdb: VdbFile; schema: SchemaStore }, target: string, select: string, values: DbValue[], ui: RunUi): Promise<RunOutcome> {
  const n = Number((await o.vdb.query(`SELECT COUNT(*) FROM (${select})`, values)).rows[0][0]);
  if (await o.schema.get(target)) {
    if (!await ui.confirm(`The existing table '${target}' will be deleted before you run the query.\n\nDo you want to continue anyway?`)) return 'cancelled';
  }
  if (!await ui.confirm(`You are about to paste ${plural(n)} into a new table.\n\n${NO_UNDO}\nAre you sure you want to create a new table with the selected records?`)) return 'cancelled';
  if (await o.schema.get(target)) await o.schema.drop(target);
  await o.vdb.execute(`CREATE TABLE ${quote(target)} AS ${select}`, values);
  return 'done';
}

async function actionQuery(vdb: VdbFile, kind: string, sql: string, values: DbValue[], ui: RunUi): Promise<RunOutcome> {
  try {
    await vdb.transaction(async tx => {
      const n = (await tx.execute(sql, values)).rowsAffected;
      const what = kind === 'append' ? `append ${plural(n)}` : kind === 'update' ? `update ${plural(n)}` : `delete ${plural(n)} from the specified table`;
      const verb = kind === 'append' ? 'append the selected rows' : kind === 'update' ? 'update these records' : 'delete the selected records';
      if (!await ui.confirm(`You are about to ${what}.\n\n${NO_UNDO}\nAre you sure you want to ${verb}?`)) throw new Cancelled();
    });
  } catch (e) {
    if (e instanceof Cancelled) return 'cancelled';
    throw e;
  }
  return 'done';
}
