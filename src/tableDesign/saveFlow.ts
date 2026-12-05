// Saving a design: the questions the designer asks on the way (name, primary key, data loss), kept apart from the DOM so
// a test can answer them. The view supplies `SavePrompts` backed by message boxes.

import { primaryKey } from '../schema/types';
import { validateTableDef } from '../schema/ddl';
import { DataLossError, type SchemaStore } from '../schema/schemaStore';
import type { DesignModel } from './designModel';

export interface SavePrompts {
  /** The name for a new table; null = cancelled. */
  askName(suggestion: string): Promise<string | null>;
  /** "There is no primary key defined. Create one now?" yes / no / cancel (null). */
  askCreateKey(): Promise<boolean | null>;
  /** The warnings of a change that loses data; true = go on. */
  confirmLoss(warnings: string[]): Promise<boolean>;
  /** Problems that keep the design from being saved. */
  showProblems(messages: string[]): Promise<void>;
  showError(e: unknown): Promise<void>;
}

export type SaveResult = 'saved' | 'cancelled' | 'failed';

/** "Table1", "Table2" ... the first not taken by a table or query. */
export async function freshTableName(store: SchemaStore): Promise<string> {
  for (let n = 1; ; n++) if (!(await store.nameTaken(`Table${n}`))) return `Table${n}`;
}

/** Why `name` cannot name a table, or null. */
async function nameProblem(name: string, store: SchemaStore): Promise<string | null> {
  const errs = validateTableDef({ name, fields: [{ name: 'x', type: 'text' }], indexes: [] });
  if (errs.length) return errs.join('\n');
  return (await store.nameTaken(name)) ? `An object named '${name}' already exists. Choose another name.` : null;
}

/** Asks until the name is usable (or the user gives up). */
export async function chooseName(store: SchemaStore, p: SavePrompts): Promise<string | null> {
  let suggestion = await freshTableName(store);
  for (;;) {
    const name = await p.askName(suggestion);
    if (name === null) return null;
    const trimmed = name.trim();
    const problem = await nameProblem(trimmed, store);
    if (!problem) return trimmed;
    await p.showProblems([problem]);
    suggestion = trimmed;
  }
}

/**
 * Saves `model` into the store: creates the table (new) or alters it, then reloads the model from the store so source
 * names are the stored names. Cancelling any question leaves everything as it was.
 */
export async function runSave(model: DesignModel, store: SchemaStore, p: SavePrompts): Promise<SaveResult> {
  model.stripBlankRows();
  const problems = model.problems();
  if (problems.length) {
    await p.showProblems(problems);
    return 'failed';
  }
  try {
    const wasNew = model.isNew;
    const original = model.name;
    if (wasNew) {
      // the classic order: the name first, then (for a new table only) the offer of a key
      const name = await chooseName(store, p);
      if (name === null) return 'cancelled';
      if (!primaryKey(model.toDef())) {
        const answer = await p.askCreateKey();
        if (answer === null) return 'cancelled';
        if (answer) model.ensurePrimaryKey();
      }
      model.name = name;
      await store.create(model.toNewDef());
    } else {
      const warnings = await store.planAlter(original, model.toDef());
      if (warnings.length && !(await p.confirmLoss(warnings))) return 'cancelled';
      await store.alter(original, model.toDef(), { force: warnings.length > 0 });
    }
    model.load(await store.get(model.name));
    return 'saved';
  } catch (e) {
    // a table changed under us by another route, or a rule only the store can judge
    if (e instanceof DataLossError) await p.showProblems(e.warnings); else await p.showError(e);
    return 'failed';
  }
}
