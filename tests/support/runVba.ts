// Runs VBA code against a .vdb file headless: an AccessSession on an InlineFormHost whose database is a NodeSqliteDb.
import type { Backend } from '@vb/backend/backend';
import { InlineFormHost } from '@vb/run/inlineFormHost';
import type { Project } from '@vb/model/types';
import { newProject } from '@vb/model/controls';
import { AccessSession } from '../../src/vba/accessSession';
import { NodeSqliteDb } from './nodeSqliteDb';

export function moduleProject(code: string): Project {
  const p = newProject();
  p.forms = [];
  p.modules = [{ id: 'm1', name: 'Module1', code }];
  return p;
}

/**
 * Runs Module1.<proc> against `dbPath` and resolves with the Debug.Print output once the program has ended. MsgBox
 * prompts are collected in `msgs` (and answered OK); an unhandled error ends the program and is recorded in `errors`.
 */
export async function runVba(dbPath: string, code: string, o: { proc?: string; program?: NodeSqliteDb } = {}):
  Promise<{ out: string; msgs: string[]; errors: string[] }> {
  const program = o.program ?? new NodeSqliteDb();
  const container = document.createElement('div');
  document.body.appendChild(container);
  const host = new InlineFormHost(container, program as unknown as Backend);
  const msgs: string[] = [], errors: string[] = [];
  host.messageBox = async m => { msgs.push(m.prompt); return 1; };
  host.runtimeErrorBox = async e => { errors.push(`${e.number}: ${e.description}`); return 'end'; };
  let out = '';
  let ended!: () => void;
  const done = new Promise<void>(r => { ended = r; });
  const session = new AccessSession(moduleProject(code), host, {
    debugPrint: (t, nl) => { out += nl ? `${t}\n` : t; },
    onBreak: async () => 'end',
    onEnded: () => ended(),
    readFile: async () => { throw new Error('ENOENT'); },
    appPath: '/',
  }, { dbPath, dbName: dbPath });
  await session.runProcedure('Module1', o.proc ?? 'Main');
  await done;
  container.remove();
  return { out, msgs, errors };
}
