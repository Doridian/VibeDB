// Values between the program and the database where no field type tells how (parameters, domain criteria).

import type { DbValue } from '@vb/backend/backend';
import { toDb } from '@vb/run/data/dbValues';
import { isObject, type VBValue } from '@vb/lang/values';

/** A VBA value as a database value: dates as stored text, True as 1, Null/Empty as NULL. */
export function dbValueOfVb(v: VBValue): DbValue {
  if (isObject(v) && v.defaultMember !== undefined) v = v.getMember(v.defaultMember, []);
  return toDb(v, 'variant');
}
