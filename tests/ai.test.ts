// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Backend } from '@vb/backend/backend';
import { vdbApiOver } from '../src/backend/vdbApi';
import { VdbFile } from '../src/db/vdbFile';
import { SchemaStore } from '../src/schema/schemaStore';
import { RelationshipStore } from '../src/schema/relationships';
import { QueryStore } from '../src/query/queryStore';
import { openQueryDesign } from '../src/query/design/queryDesign';
import { buildFromProposal } from '../src/ai/build';
import { describeDatabase } from '../src/ai/context';
import { askModel } from '../src/ai/client';
import { AiFeatures } from '../src/ai/aiFeatures';
import { FAKE_SQL, LIBRARY_PROPOSAL, createFakeAiBackend } from '../src/ai/fakeAi';
import { extractSql } from '../src/ai/nlQuery';
import { SCHEMA_SYSTEM_PROMPT } from '../src/ai/prompts';
import { parseProposal } from '../src/ai/proposal';
import { NodeSqliteDb } from './support/nodeSqliteDb';
import { FakeQueryApi } from './support/fakeQueryApi';

const fenced = (o: unknown) => `Here you go:\n\`\`\`json\n${JSON.stringify(o)}\n\`\`\``;

describe('proposal validation', () => {
  it('repairs the canned proposal and reports what it changed', () => {
    const { proposal, problems } = parseProposal(fenced(LIBRARY_PROPOSAL));
    expect(proposal!.tables.map(t => t.name)).toEqual(['Members', 'Books', 'Loans', 'Fines']);
    const loans = proposal!.tables[2]!;
    const member = loans.fields.find(f => f.name === 'MemberID')!;
    expect(member.type).toBe('number');                      // an AutoNumber foreign key became a number
    expect(proposal!.tables[0]!.fields.find(f => f.name === 'Active')!.type).toBe('yesno');
    expect(proposal!.tables[1]!.fields.find(f => f.name === 'Copies')).toMatchObject({ type: 'number', numberSize: 'integer' });
    expect(proposal!.tables[3]!.fields.find(f => f.name === 'Reason')).toMatchObject({ type: 'text', size: 100 });
    expect(proposal!.relationships).toHaveLength(3);          // the one to 'Nowhere' was skipped
    expect(problems.some(p => /Nowhere/.test(p))).toBe(true);
    expect(problems.some(p => /MemberID.*Number/.test(p))).toBe(true);
  });

  it('refuses answers that are not a database', () => {
    expect(parseProposal('Sorry, I cannot do that').proposal).toBeNull();
    expect(parseProposal('{"tables": [').proposal).toBeNull();
    expect(parseProposal('{"foo": 1}').proposal).toBeNull();
    expect(parseProposal('{"tables": [{"name": "vdb_x", "fields": [{"name": "a"}]}]}').proposal).toBeNull();
  });

  it('adds a key, drops duplicates and clamps sizes', () => {
    const { proposal, problems } = parseProposal(JSON.stringify({ tables: [
      { name: 'Pets', fields: [{ name: 'Name', type: 'text', size: 999 }, { name: 'name' }, { name: 'Bad.Name', type: 'weird' }] },
      { name: 'pets', fields: [{ name: 'X' }] },
    ] }));
    const t = proposal!.tables[0]!;
    expect(proposal!.tables).toHaveLength(1);
    expect(t.fields.map(f => f.name)).toEqual(['ID', 'Name', 'Bad_Name']);
    expect(t.fields[1]!.size).toBe(255);
    expect(t.fields[2]!.type).toBe('text');
    expect(t.primaryKey).toEqual(['ID']);
    expect(problems.length).toBeGreaterThanOrEqual(4);
  });
});

describe('building from a proposal', () => {
  let dir: string, vdb: VdbFile;
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-ai-'));
    vdb = await VdbFile.open(vdbApiOver(new NodeSqliteDb()), path.join(dir, 'lib.vdb'));
  });
  afterEach(async () => { await vdb.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('creates tables, enforced relationships, sample rows and only compiling select queries', async () => {
    const { proposal } = parseProposal(fenced(LIBRARY_PROPOSAL));
    const report = await buildFromProposal(vdb, proposal!);
    expect(report.tables).toHaveLength(4);
    expect(report.relationships).toBe(3);
    expect(report.rows).toBe(7);
    expect(report.queries).toEqual(['Overdue Loans', 'Unpaid Fines']);
    expect(report.messages.some(m => /Broken/.test(m))).toBe(true);
    expect(report.messages.some(m => /Wipe/.test(m))).toBe(true);

    const schema = new SchemaStore(vdb);
    const rels = await new RelationshipStore(vdb, schema).list();
    expect(rels.every(r => r.enforce)).toBe(true);
    expect(rels.find(r => r.foreignTable === 'Fines')!.cascadeDelete).toBe(true);
    expect((await schema.get('Members'))!.fields.find(f => f.name === 'FullName')).toMatchObject({ required: true, caption: 'Full Name' });
    expect(await new QueryStore(vdb, schema).names()).toEqual(['Overdue Loans', 'Unpaid Fines']);
    // enforcement is real: a loan for a member that does not exist is refused
    await expect(vdb.execute('INSERT INTO Loans (MemberID, BookID) VALUES (99, 1)')).rejects.toThrow();
    expect((await vdb.query('SELECT COUNT(*) FROM Fines')).rows[0]![0]).toBe(1);
  });

  it('leaves out what the user unchecked', async () => {
    const { proposal } = parseProposal(fenced(LIBRARY_PROPOSAL));
    proposal!.tables.find(t => t.name === 'Fines')!.include = false;
    proposal!.tables.find(t => t.name === 'Books')!.fields.find(f => f.name === 'Isbn')!.include = false;
    proposal!.samples.forEach(s => { s.include = false; });
    const report = await buildFromProposal(vdb, proposal!);
    expect(report.tables).toEqual(['Members', 'Books', 'Loans']);
    expect(report.rows).toBe(0);
    expect(report.relationships).toBe(2);
    expect((await new SchemaStore(vdb).get('Books'))!.fields.map(f => f.name)).not.toContain('Isbn');
  });

  it('puts the schema into the prompt context', async () => {
    const { proposal } = parseProposal(fenced(LIBRARY_PROPOSAL));
    await buildFromProposal(vdb, proposal!);
    const schema = new SchemaStore(vdb);
    const text = await describeDatabase(schema, new RelationshipStore(vdb, schema), new QueryStore(vdb, schema));
    expect(text).toContain('Table Members');
    expect(text).toContain('FullName Text(60) required');
    expect(text).toMatch(/Members\.MemberID -> Loans\.MemberID/);
    expect(text).toContain('Overdue Loans');
  });
});

describe('natural language to SQL', () => {
  it('picks SQL out of an answer', () => {
    expect(extractSql('```sql\nSELECT 1;\n```')).toBe('SELECT 1');
    expect(extractSql('SELECT a FROM b')).toBe('SELECT a FROM b');
    expect(extractSql('There is no such table.')).toBeNull();
  });

  const fake = () => createFakeAiBackend({
    loadSettings: async () => null, saveSettings: async () => {}, aiListModels: async () => [],
  } as unknown as Backend);

  const press = async (label: string) => vi.waitFor(() => {
    const b = [...document.querySelectorAll('.dlg98-overlay:last-of-type button')].find(x => x.textContent === label) as HTMLButtonElement | undefined;
    if (!b) throw new Error(`no ${label}`);
    b.click();
  });

  it('askModel streams from the fake backend and sends system and user text', async () => {
    const f = fake();
    const answer = await askModel({ doc: document, backend: f.backend, system: 'sys', user: 'usr', label: 'Working...', openSettings: async () => {} });
    expect(answer).toContain('fake AI');
    expect(f.calls[0]!.messages.map(m => m.role)).toEqual(['system', 'user']);
  });

  it('the schema prompt asks for the documented JSON and mentions VibeDB types', () => {
    expect(SCHEMA_SYSTEM_PROMPT).toContain('autonumber');
    expect(SCHEMA_SYSTEM_PROMPT).toContain('"relationships"');
  });

  it('Ask... in Query Design puts the SQL into SQL view and shows the design; the prompt has the schema', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-ai-'));
    const vdb = await VdbFile.open(vdbApiOver(new NodeSqliteDb()), path.join(dir, 'q.vdb'));
    try {
      await buildFromProposal(vdb, parseProposal(fenced(LIBRARY_PROPOSAL)).proposal!);
      const schema = new SchemaStore(vdb), queries = new QueryStore(vdb, schema);
      const f = fake();
      const ai = new AiFeatures({
        doc: document, backend: f.backend, vdbApi: vdbApiOver(new NodeSqliteDb()), ide: {} as never,
        stores: () => ({ vdb, schema, queries }), pickNewPath: async () => null, closeDatabase: async () => true, openPath: async () => {}, showError: async () => {},
      });
      const host = document.createElement('div');
      document.body.replaceChildren(host);
      const api = new FakeQueryApi();
      api.sourceList = [{ name: 'Members', kind: 'table' }, { name: 'Loans', kind: 'table' }];
      api.fieldMap = { Members: [{ name: 'MemberID', primaryKey: true }, { name: 'FullName' }], Loans: [{ name: 'LoanID', primaryKey: true }, { name: 'MemberID' }] };
      const runs: string[] = [];
      const win = await openQueryDesign({
        mdiHost: host, api, name: null, offset: 0, relationships: async () => [], run: async s => { runs.push(s); }, onSaved: () => {}, onError: e => { throw e; },
        ask: () => ai.askForSql(),
      });
      win.win.body.querySelector<HTMLButtonElement>('button[title="Ask..."]')!.click();
      await vi.waitFor(() => { if (!document.querySelector('[data-testid="ai-ask"]')) throw new Error('no ask dialog'); });
      (document.querySelector('[data-testid="ai-ask"]') as HTMLTextAreaElement).value = 'members with their number of loans';
      await press('Write SQL');
      await vi.waitFor(() => { if (win.win.body.querySelector<HTMLTextAreaElement>('textarea.qd-sql')!.value !== FAKE_SQL) throw new Error('not yet'); }, { timeout: 5000 });
      expect(runs).toEqual([]);                                // never run for the user
      const user = f.calls[0]!.messages[1]!.content as string;
      expect(user).toContain('Table Members');
      expect(user).toContain('Request: members with their number of loans');
      expect(f.calls[0]!.messages[0]!.content as string).toContain('Jet SQL');
    } finally {
      await vdb.close(); fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
