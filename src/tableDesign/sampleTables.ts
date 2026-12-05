// The sample tables of the Table Wizard (original designs) and the rules that turn a choice of their fields into a table.

import { newField, type DataType, type FieldDef, type NumberSize, type TableDef } from '../schema/types';

export interface SampleField { name: string; type: DataType; size?: number; numberSize?: NumberSize; format?: string }
export interface SampleTable { name: string; fields: SampleField[] }

const t = (name: string, size = 50): SampleField => ({ name, type: 'text', size });
const d = (name: string): SampleField => ({ name, type: 'datetime' });
const m = (name: string): SampleField => ({ name, type: 'memo' });
const n = (name: string, numberSize: NumberSize = 'long'): SampleField => ({ name, type: 'number', numberSize });
const c = (name: string): SampleField => ({ name, type: 'currency' });
const y = (name: string): SampleField => ({ name, type: 'yesno' });
const id = (name: string): SampleField => ({ name, type: 'autonumber' });

export const SAMPLE_TABLES: SampleTable[] = [
  { name: 'Contacts', fields: [id('ContactID'), t('FirstName'), t('LastName'), t('Company'), t('JobTitle'), t('Address', 100), t('City'), t('PostalCode', 20), t('Country'), t('HomePhone', 30), t('MobilePhone', 30), t('EmailAddress', 100), d('Birthdate'), m('Notes')] },
  { name: 'Products', fields: [id('ProductID'), t('ProductName', 100), t('Category'), t('SupplierName'), t('QuantityPerUnit', 30), c('UnitPrice'), n('UnitsInStock', 'integer'), n('UnitsOnOrder', 'integer'), n('ReorderLevel', 'integer'), y('Discontinued'), m('Description')] },
  { name: 'Orders', fields: [id('OrderID'), n('CustomerID'), n('EmployeeID'), d('OrderDate'), d('RequiredDate'), d('ShippedDate'), t('ShipVia', 30), c('Freight'), t('ShipName'), t('ShipAddress', 100), t('ShipCity'), t('ShipCountry'), y('Paid')] },
  { name: 'Tasks', fields: [id('TaskID'), t('TaskName', 100), m('Description'), n('AssignedTo'), d('StartDate'), d('DueDate'), d('CompletedDate'), n('PercentComplete', 'byte'), t('Priority', 20), t('Status', 20), y('Completed')] },
  { name: 'Employees', fields: [id('EmployeeID'), t('FirstName'), t('LastName'), t('Title'), t('Department'), d('HireDate'), d('Birthdate'), t('Address', 100), t('City'), t('PostalCode', 20), t('HomePhone', 30), t('Extension', 10), c('Salary'), n('ReportsTo'), m('Notes')] },
  { name: 'Events', fields: [id('EventID'), t('EventName', 100), t('Location', 100), d('StartDate'), d('EndDate'), n('MaxAttendees', 'integer'), c('TicketPrice'), t('Organizer'), y('Cancelled'), m('Description')] },
];

export interface WizardChoice {
  tableName: string;
  /** The picked fields in order, with the names the user gave them. */
  fields: SampleField[];
  /** 'auto': the wizard adds an AutoNumber key (or uses a chosen AutoNumber field); 'field': `keyField`; 'none'. */
  key: 'auto' | 'field' | 'none';
  keyField?: string;
}

const lc = (s: string) => s.toLowerCase();

/** Field properties from a sample field (the classic defaults of its type). */
export function fieldOf(s: SampleField): FieldDef {
  const f = newField(s.name, s.type);
  if (s.size) f.size = s.size;
  if (s.numberSize) f.numberSize = s.numberSize;
  if (s.format) f.format = s.format;
  return f;
}

/** The table the wizard makes. */
export function tableFromChoice(c: WizardChoice): TableDef {
  const fields = c.fields.map(fieldOf);
  const def: TableDef = { name: c.tableName, fields, indexes: [] };
  let keyName: string | undefined;
  if (c.key === 'auto') {
    const own = fields.find(f => f.type === 'autonumber');
    if (own) keyName = own.name;
    else {
      keyName = 'ID';
      for (let k = 1; fields.some(f => lc(f.name) === lc(keyName!)); k++) keyName = `ID${k}`;
      def.fields = [newField(keyName, 'autonumber'), ...fields];
    }
  } else if (c.key === 'field' && c.keyField) keyName = c.keyField;
  if (keyName) def.indexes = [{ name: 'PrimaryKey', primary: true, unique: true, fields: [{ name: keyName }] }];
  return def;
}

/** Why the choice cannot be made into a table (empty: fine). */
export function choiceProblems(c: WizardChoice, tableTaken: boolean): string[] {
  const out: string[] = [];
  if (!c.fields.length) out.push('Choose at least one field for your new table.');
  const names = c.fields.map(f => f.name.trim());
  if (names.some(x => !x)) out.push('A field needs a name.');
  const dup = names.find((x, i) => names.findIndex(o => lc(o) === lc(x)) !== i);
  if (dup) out.push(`The field name '${dup}' is used more than once.`);
  if (!c.tableName.trim()) out.push('Enter a name for your new table.');
  else if (tableTaken) out.push(`An object named '${c.tableName.trim()}' already exists. Choose another name.`);
  if (c.key === 'field' && c.keyField) {
    const k = c.fields.find(f => lc(f.name) === lc(c.keyField!));
    if (k && (k.type === 'memo' || k.type === 'ole' || k.type === 'hyperlink')) out.push('Memo fields cannot be the primary key.');
  }
  return out;
}
