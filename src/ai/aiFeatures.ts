// What the shell calls for the AI features: settings, the "describe your database" wizard, natural-language queries and the
// code assistant. The AI server settings live with VibeBasic's own settings store (never in a .vdb).

import { askAi as askCodeAi } from '@vb/ai/askDialog';
import { registerAiOptionsTab } from '@vb/ai/optionsTab';
import type { AiChatOptions } from '@vb/ai/sse';
import type { ChatMessage } from '@vb/ai/types';
import { getCodeWindow } from '@vb/ide/codeWindow';
import { showOptions } from '@vb/ide/optionsDialog';
import type { IdeState } from '@vb/ide/ideState';
import { messageBox98 } from '@vb/ui98/dialogs';
import type { VdbApi } from '../backend/vdbApi';
import { VdbFile } from '../db/vdbFile';
import { QueryStore } from '../query/queryStore';
import { RelationshipStore } from '../schema/relationships';
import { SchemaStore } from '../schema/schemaStore';
import { buildFromProposal } from './build';
import { AI_TITLE, askModel, settingsOrSetup, type AiBackend } from './client';
import { describeDatabase } from './context';
import { buildQueryRequest, extractSql } from './nlQuery';
import { ACCESS_OBJECT_MODEL, SCHEMA_SYSTEM_PROMPT } from './prompts';
import { parseProposal } from './proposal';
import { askQueryDialog, describeDialog, reportDialog, reviewDialog } from './ui';

export interface AiHost {
  doc: Document;
  backend: AiBackend;
  vdbApi: VdbApi;
  ide: IdeState;
  /** The open database's stores (null when none is open). */
  stores(): { vdb: VdbFile; schema: SchemaStore; queries: QueryStore } | null;
  /** A file name for the new database (the Save dialog); null when cancelled. */
  pickNewPath(): Promise<string | null>;
  /** Closes the open database (asking about changes); false when the user cancelled. */
  closeDatabase(): Promise<boolean>;
  openPath(path: string): Promise<void>;
  showError(e: unknown): Promise<void>;
}

export class AiFeatures {
  private registered = false;
  constructor(private readonly host: AiHost) {}

  /** Tools > AI Settings...: Options on the AI tab (base URL, API key, model, LAN search). */
  async openSettings(): Promise<void> {
    if (!this.registered) { registerAiOptionsTab(this.host.backend as Parameters<typeof registerAiOptionsTab>[0]); this.registered = true; }
    await showOptions(this.host.ide, this.host.backend, this.host.doc, 'AI');
  }

  private ask(system: string, user: string, label: string): Promise<string | null> {
    return askModel({ doc: this.host.doc, backend: this.host.backend, system, user, label, openSettings: () => this.openSettings() });
  }

  // -- describe your database ------------------------------------------------------------------------------------------

  /** File > New Database from Description...: describe, review, pick a file, build, open. */
  async describeDatabase(): Promise<void> {
    const { doc } = this.host;
    const description = await describeDialog(doc);
    if (!description) return;
    const answer = await this.ask(SCHEMA_SYSTEM_PROMPT, `Database to design: ${description}`, 'Designing your database...');
    if (answer === null) return;
    const { proposal, problems } = parseProposal(answer);
    if (!proposal) {
      await messageBox98(doc, { prompt: `The AI's answer could not be used as a database design.\n\n${problems.join('\n')}\n\nTry again, perhaps with a more detailed description.`, title: AI_TITLE, buttons: 48 });
      return;
    }
    if (!(await reviewDialog(doc, proposal, problems, description))) return;
    if (!proposal.tables.some(t => t.include)) {
      await messageBox98(doc, { prompt: 'No table is checked, so there is nothing to create.', title: AI_TITLE, buttons: 48 });
      return;
    }
    const picked = await this.host.pickNewPath();
    if (!picked) return;
    const path = /\.vdb$/i.test(picked) ? picked : `${picked}.vdb`;
    if (!(await this.host.closeDatabase())) return;
    let report;
    doc.body.style.cursor = 'wait';
    try {
      const vdb = await VdbFile.open(this.host.vdbApi, path);
      try {
        if ((await vdb.tables()).length) throw new Error('That file already contains a database. Choose a new file name.');
        report = await buildFromProposal(vdb, proposal);
      } finally { await vdb.close(); }
    } catch (e) {
      await this.host.showError(e);
      return;
    } finally { doc.body.style.cursor = ''; }
    await this.host.openPath(path);
    await reportDialog(doc, report);
  }

  // -- natural language to query -----------------------------------------------------------------------------------------

  /** Query Design's "Ask...": the SQL the model wrote for a request, or null (cancelled, failed, or no SQL in the answer). */
  async askForSql(): Promise<string | null> {
    const s = this.host.stores();
    if (!s) return null;
    const question = await askQueryDialog(this.host.doc);
    if (!question) return null;
    const text = await describeDatabase(s.schema, new RelationshipStore(s.vdb, s.schema), s.queries);
    const req = buildQueryRequest(text, question);
    const answer = await this.ask(req.system, req.user, 'Writing the query...');
    if (answer === null) return null;
    const sql = extractSql(answer);
    if (!sql) {
      await messageBox98(this.host.doc, { prompt: `The AI did not write a query.\n\n${answer.trim().slice(0, 600)}`, title: AI_TITLE, buttons: 48 });
      return null;
    }
    const problem = await s.queries.check(sql);
    if (problem) await messageBox98(this.host.doc, { prompt: `The query was put into SQL view, but it does not compile yet:\n\n${problem}`, title: AI_TITLE, buttons: 48 });
    return sql;
  }

  // -- the code assistant ------------------------------------------------------------------------------------------------

  /** The backend VibeBasic's Ask AI uses in a code window: its system prompt gets the Access object model and the schema. */
  codeBackend(): AiBackend {
    const host = this.host;
    const b = Object.create(host.backend) as AiBackend;
    b.aiChat = async (url: string, key: string, model: string, messages: ChatMessage[], effort?: string, opts?: AiChatOptions) => {
      const s = host.stores();
      const schema = s ? await describeDatabase(s.schema, new RelationshipStore(s.vdb, s.schema), s.queries).catch(() => '') : '';
      const extra = `\n\n${ACCESS_OBJECT_MODEL}\n\n${schema}`;
      const patched = messages.map((m, i) => (i === 0 && m.role === 'system' && typeof m.content === 'string' ? { ...m, content: m.content + extra } : m));
      return host.backend.aiChat(url, key, model, patched, effort, opts);
    };
    return b;
  }

  /** Tools > Ask AI About Code...: VibeBasic's Ask AI on the active code window (form or standard module). */
  async askAboutCode(): Promise<void> {
    const { ide, doc } = this.host;
    if (ide.activeView.kind !== 'code') {
      await messageBox98(doc, { prompt: 'Open a form module or a standard module first.', title: AI_TITLE, buttons: 48 });
      return;
    }
    if (!(await settingsOrSetup(doc, this.host.backend, () => this.openSettings()))) return;
    await askCodeAi(ide, this.codeBackend() as Parameters<typeof askCodeAi>[1], { codeWindowFor: id => getCodeWindow(ide, id) }, doc);
  }
}
