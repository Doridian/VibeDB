// A fake AI provider (no network): canned answers for the dev harness (dev.html?fakeai) and the tests. It wraps a Backend and
// replaces its AI settings and aiChat.

import type { Backend } from '@vb/backend/backend';
import type { ChatMessage } from '@vb/ai/types';
import type { AiChatOptions } from '@vb/ai/sse';

/** A lending library, with a few defects on purpose (an AutoNumber foreign key, an unknown type, a bad relationship) for the validator to repair. */
export const LIBRARY_PROPOSAL = {
  tables: [
    { name: 'Members', description: 'People who borrow books', primaryKey: ['MemberID'], fields: [
      { name: 'MemberID', type: 'autonumber', caption: 'Member ID' },
      { name: 'FullName', type: 'text', size: 60, required: true, caption: 'Full Name' },
      { name: 'Email', type: 'text', size: 80, validationRule: 'Like "*@*"', validationText: 'Enter an e-mail address.' },
      { name: 'JoinedOn', type: 'datetime', format: 'Short Date', defaultValue: 'Date()', caption: 'Joined On' },
      { name: 'Active', type: 'yesno' },
    ] },
    { name: 'Books', description: 'The catalogue', primaryKey: ['BookID'], fields: [
      { name: 'BookID', type: 'autonumber', caption: 'Book ID' },
      { name: 'Title', type: 'text', size: 120, required: true },
      { name: 'Author', type: 'text', size: 80 },
      { name: 'Isbn', type: 'text', size: 20, caption: 'ISBN' },
      { name: 'Copies', type: 'integer', defaultValue: '1', validationRule: '>=0', validationText: 'Copies cannot be negative.' },
    ] },
    { name: 'Loans', description: 'Who has which book', primaryKey: ['LoanID'], fields: [
      { name: 'LoanID', type: 'autonumber', caption: 'Loan ID' },
      { name: 'MemberID', type: 'autonumber', caption: 'Member' },
      { name: 'BookID', type: 'number', caption: 'Book' },
      { name: 'LoanedOn', type: 'datetime', format: 'Short Date', defaultValue: 'Date()', caption: 'Loaned On' },
      { name: 'DueDate', type: 'datetime', format: 'Short Date', caption: 'Due Date' },
      { name: 'ReturnedOn', type: 'datetime', format: 'Short Date', caption: 'Returned On' },
    ] },
    { name: 'Fines', description: 'Late fees', primaryKey: ['FineID'], fields: [
      { name: 'FineID', type: 'autonumber', caption: 'Fine ID' },
      { name: 'LoanID', type: 'number' },
      { name: 'Amount', type: 'currency', validationRule: '>0', validationText: 'A fine is more than zero.' },
      { name: 'Paid', type: 'yesno' },
      { name: 'Reason', type: 'varchar', size: 100 },
    ] },
  ],
  relationships: [
    { table: 'Members', field: 'MemberID', foreignTable: 'Loans', foreignField: 'MemberID', enforce: true, cascadeUpdate: true, cascadeDelete: false },
    { table: 'Books', field: 'BookID', foreignTable: 'Loans', foreignField: 'BookID', enforce: true, cascadeUpdate: true, cascadeDelete: false },
    { table: 'Loans', field: 'LoanID', foreignTable: 'Fines', foreignField: 'LoanID', enforce: true, cascadeUpdate: true, cascadeDelete: true },
    { table: 'Members', field: 'MemberID', foreignTable: 'Nowhere', foreignField: 'MemberID' },
  ],
  sampleRows: {
    Members: [{ FullName: 'Ada Lovelace', Email: 'ada@example.com', JoinedOn: '2024-03-01', Active: true }, { FullName: 'Alan Turing', Email: 'alan@example.com', JoinedOn: '2024-04-12', Active: true }],
    Books: [{ Title: 'The Mythical Man-Month', Author: 'Fred Brooks', Isbn: '0201835959', Copies: 2 }, { Title: 'Code', Author: 'Charles Petzold', Isbn: '0735611319', Copies: 1 }],
    Loans: [{ MemberID: 1, BookID: 2, LoanedOn: '2026-10-01', DueDate: '2026-10-22' }, { MemberID: 2, BookID: 1, LoanedOn: '2026-11-03', DueDate: '2026-11-24', ReturnedOn: '2026-11-30' }],
    Fines: [{ LoanID: 2, Amount: 3.5, Paid: false, Reason: 'Six days late' }],
  },
  queries: [
    { name: 'Overdue Loans', sql: 'SELECT Members.FullName, Books.Title, Loans.DueDate FROM (Members INNER JOIN Loans ON Members.MemberID = Loans.MemberID) INNER JOIN Books ON Books.BookID = Loans.BookID WHERE Loans.ReturnedOn Is Null AND Loans.DueDate < Date()' },
    { name: 'Unpaid Fines', sql: 'SELECT LoanID, Amount FROM Fines WHERE Paid = False' },
    { name: 'Broken', sql: 'SELECT * FROM NoSuchTable' },
    { name: 'Wipe', sql: 'DELETE FROM Fines' },
  ],
};

export const FAKE_SQL = 'SELECT Members.FullName, Count(Loans.LoanID) AS LoanCount\nFROM Members INNER JOIN Loans ON Members.MemberID = Loans.MemberID\nGROUP BY Members.FullName\nORDER BY Count(Loans.LoanID) DESC';

export type FakeResponder = (messages: ChatMessage[]) => string;

/** The default: a proposal for the schema prompt, SQL for the query prompt, a sentence otherwise. */
export const defaultResponder: FakeResponder = messages => {
  const system = typeof messages[0]?.content === 'string' ? messages[0].content : '';
  if (system.includes('design small desktop databases')) return `\`\`\`json\n${JSON.stringify(LIBRARY_PROPOSAL, null, 2)}\n\`\`\``;
  if (system.includes('Jet SQL')) return `\`\`\`sql\n${FAKE_SQL}\n\`\`\``;
  return 'This is the fake AI provider.';
};

export interface FakeAi { backend: Backend; calls: { messages: ChatMessage[] }[] }

/** `backend` with AI settings that point at a fake model and an aiChat that streams `respond`'s answer (in chunks, `delayMs` apart). */
export function createFakeAiBackend(backend: Backend, respond: FakeResponder = defaultResponder, delayMs = 0): FakeAi {
  const calls: FakeAi['calls'] = [];
  const settings = { baseUrl: 'fake://local/v1', model: 'fake-model', apiKey: '', thinking: 'low', maxTokens: 65536 };
  const overrides: Partial<Backend> = {
    loadSettings: (async (key: string) => (key === 'ai' ? settings : backend.loadSettings(key))) as Backend['loadSettings'],
    aiListModels: async () => [{ id: 'fake-model' }],
    aiChat: async (_url: string, _key: string, _model: string, messages: ChatMessage[], _effort?: string, opts?: AiChatOptions) => {
      calls.push({ messages });
      const text = respond(messages);
      for (let i = 0; i < text.length; i += 40) {
        if (opts?.signal?.aborted) throw new Error('cancelled');
        opts?.onDelta?.('content', text.slice(i, i + 40));
        if (delayMs) await new Promise(r => setTimeout(r, delayMs));
      }
      if (opts?.signal?.aborted) throw new Error('cancelled');
      return text;
    },
  };
  return { backend: Object.assign(Object.create(backend) as Backend, overrides), calls };
}
