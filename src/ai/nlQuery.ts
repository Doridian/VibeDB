// Natural language to Jet SQL: the request text and picking the SQL out of the model's answer.

import { QUERY_SYSTEM_PROMPT } from './prompts';

/** The system and user messages for "write a query that ...", with the database's structure in the user message. */
export function buildQueryRequest(databaseText: string, question: string): { system: string; user: string } {
  return { system: QUERY_SYSTEM_PROMPT, user: `${databaseText}\n\nRequest: ${question}` };
}

const START = /^\s*(SELECT|TRANSFORM|PARAMETERS|INSERT|UPDATE|DELETE|WITH)\b/i;

/** The SQL of an answer: the ```sql block, or the whole text when it starts like a statement. Null when there is none. */
export function extractSql(answer: string): string | null {
  const fence = /```(?:sql|jet|access)?\s*\n?([\s\S]*?)```/i.exec(answer);
  let sql = (fence ? fence[1]! : answer).trim();
  if (!fence && !START.test(sql)) return null;
  if (!START.test(sql)) return null;
  sql = sql.replace(/;\s*$/, '').trim();
  return sql || null;
}
