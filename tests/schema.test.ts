import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { vdbApiOver } from '../src/backend/vdbApi';
import { VdbFile } from '../src/db/vdbFile';
import { DataLossError, SchemaStore } from '../src/schema/schemaStore';
import { createTableSql, defaultSql, inferField, validateTableDef } from '../src/schema/ddl';
import { fieldIndexed, newField, type FieldDef, type TableDef } from '../src/schema/types';
import { NodeSqliteDb } from './support/nodeSqliteDb';
import initSqlJs from 'sql.js';
import type { DatabaseApi } from '@vb/backend/backend';
import { SqlJsDb, SqlJsStore } from '../src/dev/sqljsDb';

const SQL = await initSqlJs();
let n = 0;

/** The SchemaStore suite runs on both in-process SQLite engines: node:sqlite (like the desktop app) and sql.js (the browser harness). */
const BACKENDS: [string, () => { api: DatabaseApi; path: string }][] = [
  ['node:sqlite', () => ({ api: new NodeSqliteDb(), path: path.join(dir, 'Test.vdb') })],
  ['sql.js', () => ({ api: new SqlJsDb(new SqlJsStore(SQL, false)), path: `/dev/t${++n}/Test.vdb` })],
];

let dir: string;
let vdb: VdbFile;
let store: SchemaStore;

const errNo = async (p: Promise<unknown>): Promise<number> => {
  try { await p; } catch (e) { return Number(/^(-?\d+)\|/.exec((e as Error).message)?.[1] ?? 0); }
  return -1;
};

function customers(): TableDef {
  return {
    name: 'Customers',
    description: 'People who buy things',
    fields: [
      { ...newField('ID', 'autonumber'), caption: 'Customer ID' },
      { ...newField('Name'), size: 40, required: true, caption: 'Customer Name', allowZeroLength: false },
      { ...newField('City'), size: 30, description: 'Where they live' },
      { ...newField('Balance', 'currency'), format: 'Currency', decimalPlaces: 2 },
      { ...newField('Visits', 'number'), numberSize: 'integer' },
      { ...newField('Rating', 'number'), numberSize: 'single', defaultValue: '' },
      { ...newField('Since', 'datetime'), defaultValue: 'Date()', format: 'Short Date' },
      { ...newField('Active', 'yesno'), defaultValue: 'Yes' },
      newField('Notes', 'memo'),
      newField('Photo', 'ole'),
      newField('Web', 'hyperlink'),
      { ...newField('Code', 'text'), size: 5, lookup: { displayControl: 'combobox', rowSourceType: 'values', rowSource: 'A;B;C', limitToList: true } },
    ],
    indexes: [
      { name: 'PrimaryKey', primary: true, unique: true, fields: [{ name: 'ID' }] },
      { name: 'City', fields: [{ name: 'City' }] },
      { name: 'NameCity', unique: true, fields: [{ name: 'Name' }, { name: 'City', descending: true }] },
    ],
  };
}

const strip = (t: TableDef): TableDef => JSON.parse(JSON.stringify(t));

describe('ddl', () => {
  it('maps every data type to a declared type both readers understand', () => {
    const sql = createTableSql(customers());
    expect(sql).toContain('"ID" INTEGER PRIMARY KEY AUTOINCREMENT');
    expect(sql).toContain('"Name" VARCHAR(40) NOT NULL');
    expect(sql).toContain('"Balance" CURRENCY');
    expect(sql).toContain('"Visits" SMALLINT');
    expect(sql).toContain('"Rating" FLOAT');
    expect(sql).toContain(`"Since" DATETIME DEFAULT (date('now','localtime'))`);
    expect(sql).toContain('"Active" YESNO NOT NULL DEFAULT 1');
    expect(sql).toContain('"Notes" LONGTEXT');
    expect(sql).toContain('"Photo" BLOB');
  });

  it('translates the Default Values SQLite can apply', () => {
    const d = (type: FieldDef['type'], v: string) => defaultSql({ ...newField('x', type), defaultValue: v });
    expect(d('text', '"It\'s ""ok"""')).toBe(`'It''s "ok"'`);
    expect(d('number', '42')).toBe('42');
    expect(d('number', '=1.5')).toBe('1.5');
    expect(d('datetime', 'Now()')).toBe("(datetime('now','localtime'))");
    expect(d('datetime', '#2000-01-02#')).toBe("'2000-01-02'");
    expect(d('yesno', 'True')).toBe('1');
    expect(d('yesno', 'No')).toBe('0');
    expect(d('text', 'Left([Name], 1)')).toBeNull();   // an expression only forms can evaluate
  });

  it('infers fields of tables plain SQL made', () => {
    expect(inferField('a', 'INTEGER', { rowidAlias: true }).type).toBe('autonumber');
    expect(inferField('a', 'TEXT')).toMatchObject({ type: 'memo' });
    expect(inferField('a', 'VARCHAR(12)')).toMatchObject({ type: 'text', size: 12 });
    expect(inferField('a', 'NVARCHAR(1000)')).toMatchObject({ type: 'text', size: 255 });
    expect(inferField('a', 'BOOLEAN')).toMatchObject({ type: 'yesno' });
    expect(inferField('a', 'TIMESTAMP')).toMatchObject({ type: 'datetime' });
    expect(inferField('a', 'REAL')).toMatchObject({ type: 'number', numberSize: 'double' });
    expect(inferField('a', 'BIGINT')).toMatchObject({ type: 'number', numberSize: 'long' });
    expect(inferField('a', 'NUMERIC(10,2)')).toMatchObject({ type: 'number', numberSize: 'decimal', precision: 10, scale: 2 });
    expect(inferField('a', '')).toMatchObject({ type: 'text', size: 255 });
  });

  it('validates designs', () => {
    const t = customers();
    expect(validateTableDef(t)).toEqual([]);
    t.fields.push(newField('ID2', 'autonumber'), newField('name'));
    t.indexes.push({ name: 'Bad', fields: [{ name: 'Nope' }] }, { name: 'PK2', primary: true, fields: [{ name: 'Notes' }] });
    const errs = validateTableDef(t).join('\n');
    expect(errs).toMatch(/only one AutoNumber/);
    expect(errs).toMatch(/'name' is used more than once/);
    expect(errs).toMatch(/'Nope' that does not exist/);
    expect(errs).toMatch(/only one primary key/);
    expect(errs).toMatch(/Memo field cannot be part of the primary key/);
  });
});

describe.each(BACKENDS)('SchemaStore on %s', (_name, make) => {
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-schema-'));
    const b = make();
    vdb = await VdbFile.open(vdbApiOver(b.api), b.path);
    store = new SchemaStore(vdb);
  });
  afterEach(async () => {
    await vdb.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('creates a table and reads the same design back', async () => {
    await store.create(customers());
    const back = await store.get('customers');
    const want = strip(customers());
    expect(back).toEqual(want);
    expect(fieldIndexed(back!, 'City')).toBe('duplicates');
    expect(fieldIndexed(back!, 'ID')).toBe('unique');
    expect(await store.tableNames()).toEqual(['Customers']);
  });

  it('enforces sizes, Required, ranges and Allow Zero Length in the database itself', async () => {
    await store.create(customers());
    const ins = (cols: string, vals: string) => vdb.execute(`INSERT INTO Customers (${cols}) VALUES (${vals})`);
    expect(await errNo(ins('Name', "'" + 'x'.repeat(41) + "'"))).toBe(3317);   // CHECK
    expect(await errNo(ins('City', "'Bern'"))).toBe(3314);                     // NOT NULL
    expect(await errNo(ins('Name, Visits', "'A', 40000"))).toBe(3317);
    expect(await errNo(ins('Name', "''"))).toBe(3317);
    await ins('Name', "'Ada'");
    const r = await vdb.query('SELECT ID, Active, Since, Balance FROM Customers');
    expect(r.rows[0][0]).toBe(1);
    expect(r.rows[0][1]).toBe(1);   // Yes
    expect(String(r.rows[0][2])).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(r.rows[0][3]).toBe(0);   // Currency defaults to 0
  });

  it('refuses a second object with the same name, also a query', async () => {
    await store.create(customers());
    expect(await errNo(store.create({ ...customers(), name: 'CUSTOMERS' }))).toBe(3010);
    await vdb.saveObject('query', 'Recent', 'SELECT 1');
    expect(await errNo(store.create({ name: 'Recent', fields: [newField('A')], indexes: [] }))).toBe(3010);
  });

  it('numbers a non-key AutoNumber with a trigger', async () => {
    await store.create({
      name: 'Log', fields: [newField('Code'), newField('Seq', 'autonumber')],
      indexes: [{ name: 'PrimaryKey', primary: true, fields: [{ name: 'Code' }] }],
    });
    for (const c of ['a', 'b', 'c']) await vdb.execute('INSERT INTO Log (Code) VALUES (?)', [c]);
    const r = await vdb.query('SELECT Code, Seq FROM Log ORDER BY Seq');
    expect(r.rows).toEqual([['a', 1], ['b', 2], ['c', 3]]);
    expect((await store.get('Log'))!.fields[1].type).toBe('autonumber');
  });

  it('adopts tables that plain SQL made and columns SQL added', async () => {
    await vdb.execute('CREATE TABLE Pets (PetID INTEGER PRIMARY KEY, Name TEXT NOT NULL, Born DATE, Weight REAL, Indoor BOOLEAN DEFAULT 0, Tag VARCHAR(8) UNIQUE)');
    await vdb.execute('CREATE INDEX PetsByName ON Pets (Name)');
    let t = (await store.get('Pets'))!;
    expect(t.fields.map(f => [f.name, f.type])).toEqual([
      ['PetID', 'autonumber'], ['Name', 'memo'], ['Born', 'datetime'], ['Weight', 'number'], ['Indoor', 'yesno'], ['Tag', 'text'],
    ]);
    expect(t.fields[1].required).toBe(true);
    expect(t.indexes.map(i => [i.name, !!i.primary, !!i.unique])).toEqual([['PrimaryKey', true, true], ['PetsByName', false, false], ['Tag', false, true]]);

    await vdb.execute('ALTER TABLE Pets ADD COLUMN Owner VARCHAR(20)');
    t = (await store.get('Pets'))!;
    expect(t.fields.at(-1)).toMatchObject({ name: 'Owner', type: 'text', size: 20 });
  });

  it('keeps metadata when a design changes and data when a field is renamed', async () => {
    await store.create(customers());
    await vdb.execute("INSERT INTO Customers (Name, City, Visits) VALUES ('Ada', 'London', 3), ('Alan', 'Wilmslow', 7)");
    const t = (await store.get('Customers'))!;
    const next: TableDef = {
      ...t,
      fields: t.fields.map(f => (f.name === 'City' ? { ...f, name: 'Town', sourceName: 'City', caption: 'Town' } : f)),
    };
    expect(await store.planAlter('Customers', next)).toEqual([]);
    await store.alter('Customers', next);
    const back = (await store.get('Customers'))!;
    expect(back.fields.map(f => f.name)).toContain('Town');
    expect(back.fields.find(f => f.name === 'Town')!.caption).toBe('Town');
    expect(back.indexes.find(i => i.name === 'City')!.fields[0].name).toBe('Town');   // the index followed the rename
    const r = await vdb.query('SELECT Name, Town, Visits FROM Customers ORDER BY ID');
    expect(r.rows).toEqual([['Ada', 'London', 3], ['Alan', 'Wilmslow', 7]]);
  });

  it('warns before losing data, and converts when forced', async () => {
    await store.create({
      name: 'T', fields: [newField('ID', 'autonumber'), { ...newField('Qty'), size: 20 }, newField('Gone'), { ...newField('Label'), size: 20 }],
      indexes: [{ name: 'PrimaryKey', primary: true, fields: [{ name: 'ID' }] }],
    });
    await vdb.execute("INSERT INTO T (Qty, Gone, Label) VALUES ('12', 'x', 'short'), ('abc', NULL, 'a much longer label'), (' 7.6 ', NULL, NULL)");
    const t = (await store.get('T'))!;
    const next: TableDef = {
      ...t,
      fields: [t.fields[0], { ...newField('Qty', 'number'), numberSize: 'long' }, { ...newField('Label'), size: 5 }],
    };
    const warnings = await store.planAlter('T', next);
    expect(warnings.join('\n')).toMatch(/deleted field 'Gone' \(1 record\)/);
    expect(warnings.join('\n')).toMatch(/1 value in 'Qty' cannot be converted/);
    expect(warnings.join('\n')).toMatch(/1 value in 'Label' will be cut to 5 characters/);
    await expect(store.alter('T', next)).rejects.toBeInstanceOf(DataLossError);
    expect((await vdb.query('SELECT COUNT(*) FROM T WHERE Gone IS NOT NULL')).rows[0][0]).toBe(1);   // nothing changed
    await store.alter('T', next, { force: true });
    expect((await vdb.query('SELECT Qty, Label FROM T ORDER BY ID')).rows).toEqual([[12, 'short'], [null, 'a muc'], [8, null]]);
  });

  it('converts between types the way users expect', async () => {
    await store.create({
      name: 'C', fields: [newField('ID', 'autonumber'), newField('Flag'), newField('When'), newField('Amount', 'number'), newField('Yes', 'yesno')],
      indexes: [{ name: 'PrimaryKey', primary: true, fields: [{ name: 'ID' }] }],
    });
    await vdb.execute("INSERT INTO C (Flag, \"When\", Amount, Yes) VALUES ('yes', '2001-02-03', 36526, 1), ('No', 'tomorrow', 0, 0)");
    const t = (await store.get('C'))!;
    await store.alter('C', {
      ...t,
      fields: [t.fields[0], { ...newField('Flag', 'yesno') }, newField('When', 'datetime'), { ...newField('Amount', 'datetime') }, newField('Yes', 'number')],
    }, { force: true });
    expect((await vdb.query('SELECT Flag, "When", Amount, Yes FROM C ORDER BY ID')).rows).toEqual([
      [1, '2001-02-03', '2000-01-01', -1],
      [0, null, '1899-12-30', 0],
    ]);
  });

  it('refuses to make a field Required while records have no value in it', async () => {
    await store.create({ name: 'R', fields: [newField('A'), newField('B')], indexes: [] });
    await vdb.execute("INSERT INTO R (A, B) VALUES ('x', NULL)");
    const t = (await store.get('R'))!;
    expect(await errNo(store.alter('R', { ...t, fields: [t.fields[0], { ...t.fields[1], required: true }] }))).toBe(3314);
    expect(await errNo(store.alter('R', { ...t, fields: [...t.fields, { ...newField('C'), required: true, sourceName: '' }] }))).toBe(3314);
    await store.alter('R', { ...t, fields: [...t.fields, { ...newField('C'), required: true, defaultValue: '"n/a"', sourceName: '' }] });
    expect((await vdb.query('SELECT C FROM R')).rows).toEqual([['n/a']]);
  });

  it('renames a table with its indexes, AutoNumber counter and metadata; views that name it keep working', async () => {
    await store.create(customers());
    await vdb.execute("INSERT INTO Customers (Name) VALUES ('Ada'), ('Alan')");
    await vdb.execute('DELETE FROM Customers WHERE Name = \'Alan\'');
    await vdb.execute('CREATE VIEW Clients AS SELECT Name FROM Customers');
    await store.rename('Customers', 'People');
    expect(await store.tableNames()).toEqual(['People']);
    const t = (await store.get('People'))!;
    expect(t.description).toBe('People who buy things');
    expect(t.indexes.map(i => i.name)).toEqual(['PrimaryKey', 'City', 'NameCity']);
    await vdb.execute("INSERT INTO People (Name) VALUES ('Grace')");
    expect((await vdb.query("SELECT ID FROM People WHERE Name = 'Grace'")).rows[0][0]).toBe(3);   // the counter went on
    // the view still names Customers (as the classic engine's queries would break too); renaming back revives it
    await store.rename('People', 'Customers');
    expect((await vdb.query('SELECT COUNT(*) FROM Clients')).rows[0][0]).toBe(2);
  });

  it('saves descriptive properties without a rebuild, and refuses structural ones there', async () => {
    await store.create(customers());
    const t = (await store.get('Customers'))!;
    t.fields[2].caption = 'Home town';
    t.validationText = 'Nope';
    await store.saveProperties(t);
    const back = (await store.get('Customers'))!;
    expect(back.fields[2].caption).toBe('Home town');
    expect(back.validationText).toBe('Nope');
    back.fields[2].size = 10;
    await expect(store.saveProperties(back)).rejects.toThrow(/rebuilt/);
  });

  it('drops a table and its metadata', async () => {
    await store.create(customers());
    await store.drop('Customers');
    expect(await store.tableNames()).toEqual([]);
    expect((await vdb.query('SELECT COUNT(*) FROM vdb_tabledefs')).rows[0][0]).toBe(0);
  });

  it('serialises other statements around a rebuild', async () => {
    await store.create(customers());
    await vdb.execute("INSERT INTO Customers (Name) VALUES ('Ada')");
    const t = (await store.get('Customers'))!;
    const alter = store.alter('Customers', { ...t, fields: t.fields.map(f => ({ ...f, sourceName: f.name })).concat([{ ...newField('Extra'), sourceName: '' }]) });
    const save = vdb.saveObject('module', 'M', 'x');   // queued behind the rebuild, not inside its transaction
    await Promise.all([alter, save]);
    expect((await store.get('Customers'))!.fields.at(-1)!.name).toBe('Extra');
    expect((await vdb.getObject('module', 'M'))!.data).toBe('x');
  });

  // -- what the review found ------------------------------------------------------------------------------------------

  const addField = (t: TableDef, f: FieldDef): TableDef => ({ ...t, fields: [...t.fields.map(x => ({ ...x, sourceName: x.name })), { ...f, sourceName: '' }] });

  it('keeps foreign keys and triggers across a rebuild, and refuses deleting a related field', async () => {
    await vdb.execute('CREATE TABLE Owners (ID INTEGER PRIMARY KEY, Name TEXT)');
    await vdb.execute('CREATE TABLE Pets (ID INTEGER PRIMARY KEY, Owner INT REFERENCES Owners (ID) ON DELETE CASCADE, Name TEXT)');
    await vdb.execute('CREATE TABLE Audit (What TEXT)');
    await vdb.execute("CREATE TRIGGER PetsLog AFTER INSERT ON Pets BEGIN INSERT INTO Audit VALUES (NEW.Name); END");
    await vdb.execute("INSERT INTO Owners VALUES (1, 'Ada')");
    await vdb.execute("INSERT INTO Pets (Owner, Name) VALUES (1, 'Rex')");

    // the child changes: its key and trigger survive
    await store.alter('Pets', addField((await store.get('Pets'))!, newField('Color')));
    await vdb.execute("INSERT INTO Pets (Owner, Name) VALUES (1, 'Tom')");
    expect((await vdb.query('SELECT What FROM Audit')).rows).toEqual([['Rex'], ['Tom']]);
    expect(await errNo(vdb.execute("INSERT INTO Pets (Owner, Name) VALUES (9, 'Stray')"))).toBe(3201);

    // the parent changes: the child's key still points at it, and cascades
    await store.alter('Owners', addField((await store.get('Owners'))!, newField('Phone')));
    await vdb.execute('DELETE FROM Owners WHERE ID = 1');
    expect((await vdb.query('SELECT COUNT(*) FROM Pets')).rows[0][0]).toBe(0);

    const pets = (await store.get('Pets'))!;
    expect(await errNo(store.alter('Pets', { ...pets, fields: pets.fields.filter(f => f.name !== 'Owner') }, { force: true }))).toBe(3303);
    const owners = (await store.get('Owners'))!;
    const renamedId = { ...owners, fields: owners.fields.map(f => (f.name === 'ID' ? { ...f, name: 'OwnerID', sourceName: 'ID' } : f)) };
    // renaming the key the child points at is allowed: the child's foreign key follows the new name
    await store.alter('Owners', renamedId);
    expect((await vdb.query('PRAGMA foreign_key_list(Pets)')).rows[0][4]).toBe('OwnerID');
  });

  it('refuses to rebuild tables whose SQL it cannot reproduce', async () => {
    await vdb.execute('CREATE TABLE A (X INT CHECK (X > 0), Y TEXT)');
    await vdb.execute('CREATE TABLE B (X TEXT COLLATE NOCASE)');
    await vdb.execute('CREATE TABLE C (X INT, Y INT)');
    await vdb.execute('CREATE INDEX CExpr ON C (X + Y)');
    await vdb.execute('CREATE TABLE D (X INT, Y INT)');
    await vdb.execute('CREATE INDEX DPart ON D (X) WHERE Y > 0');
    for (const n of ['A', 'B', 'C', 'D']) {
      const t = (await store.get(n))!;
      await expect(store.alter(n, addField(t, newField('Z')))).rejects.toThrow(/cannot change the design/);
    }
    expect((await store.get('C'))!.indexes).toEqual([]);   // the expression index is not shown as a field index
    // an Ignore Nulls index made by SQL is understood (and can be rebuilt)
    await vdb.execute('CREATE TABLE E (X INT, Y INT)');
    await vdb.execute('CREATE INDEX EX ON E (X) WHERE X IS NOT NULL');
    const e = (await store.get('E'))!;
    expect(e.indexes).toEqual([{ name: 'EX', fields: [{ name: 'X' }], ignoreNulls: true }]);
    await store.alter('E', addField(e, newField('Z')));
  });

  it('renames a referenced table: child keys follow it', async () => {
    await store.create({ name: 'Owners', fields: [newField('ID', 'autonumber'), newField('Name')], indexes: [{ name: 'PrimaryKey', primary: true, fields: [{ name: 'ID' }] }] });
    await vdb.execute('CREATE TABLE Pets (ID INTEGER PRIMARY KEY, Owner INT REFERENCES Owners (ID))');
    await vdb.execute("INSERT INTO Owners (Name) VALUES ('Ada')");
    await vdb.execute('INSERT INTO Pets (Owner) VALUES (1)');
    await store.rename('Owners', 'People');
    await store.rename('People', 'PEOPLE');   // only the case
    const fk = await vdb.query('PRAGMA foreign_key_list(Pets)');
    expect(fk.rows[0][2]).toBe('PEOPLE');
    expect(await errNo(vdb.execute('INSERT INTO Pets (Owner) VALUES (5)'))).toBe(3201);
    expect(await store.tableNames()).toEqual(['PEOPLE', 'Pets']);
    expect((await store.get('PEOPLE'))!.fields[0].type).toBe('autonumber');
  });

  it('converts only real numbers and dates, and times to fractions of a day', async () => {
    await vdb.execute('CREATE TABLE V (S VARCHAR(30), D DATETIME)');
    const rows: [string, string | null][] = [['12', '12:00'], [' -3.5 ', '06:00:00'], ['555-1234', '2000-01-01'], ['1e5', null], ['2020-01-05', null], ['.', null]];
    for (const [s, d] of rows) await vdb.execute('INSERT INTO V VALUES (?, ?)', [s, d]);
    const t = (await store.get('V'))!;
    await store.alter('V', { ...t, fields: [{ ...newField('S', 'number'), numberSize: 'double' }, { ...newField('D', 'number'), numberSize: 'double' }] }, { force: true });
    const r = await vdb.query('SELECT S, D FROM V ORDER BY rowid');
    expect(r.rows.map(x => x[0])).toEqual([12, -3.5, null, null, null, null]);
    expect(r.rows.slice(0, 3).map(x => x[1])).toEqual([0.5, 0.25, 36526]);
  });

  it('refuses to drop system tables, and reads a Long key as a Long', async () => {
    expect(await errNo(store.drop('vdb_objects'))).toBe(3011);
    await store.create({ name: 'L', fields: [newField('K', 'number'), newField('V')], indexes: [{ name: 'PrimaryKey', primary: true, fields: [{ name: 'K' }] }] });
    expect((await store.get('L'))!.fields[0]).toMatchObject({ type: 'number', numberSize: 'long' });
  });

  it('numbers existing records when a field becomes a non-key AutoNumber', async () => {
    await store.create({ name: 'N', fields: [newField('Code'), newField('Seq')], indexes: [{ name: 'PrimaryKey', primary: true, fields: [{ name: 'Code' }] }] });
    for (const c of ['a', 'b', 'c']) await vdb.execute('INSERT INTO N (Code) VALUES (?)', [c]);
    const t = (await store.get('N'))!;
    await store.alter('N', { ...t, fields: [t.fields[0], newField('Seq', 'autonumber')] }, { force: true });
    expect((await vdb.query('SELECT Seq FROM N ORDER BY rowid')).rows).toEqual([[1], [2], [3]]);
  });

  it('names the table, not the temporary one, when a rebuild fails', async () => {
    await store.create({ name: 'U', fields: [newField('A')], indexes: [] });
    for (const a of ['x', 'x']) await vdb.execute('INSERT INTO U (A) VALUES (?)', [a]);
    const t = (await store.get('U'))!;
    const err = await store.alter('U', { ...t, indexes: [{ name: 'A', unique: true, fields: [{ name: 'A' }] }] }).catch(e => e as Error);
    expect(String(err)).not.toMatch(/vdb_tmp_/);
  });

  it('keeps Validation Rules in the file as CHECK constraints', async () => {
    const t = (rules: Partial<FieldDef>[], tableRule?: string): TableDef => ({
      name: 'R', fields: [newField('ID', 'autonumber'), ...rules.map((r, i) => ({ ...newField(`F${i}`, r.type ?? 'number'), ...r }))],
      indexes: [{ name: 'PrimaryKey', primary: true, fields: [{ name: 'ID' }] }], ...(tableRule ? { validationRule: tableRule } : {}),
    });
    await store.create(t([
      { validationRule: '>=0 And <=1' }, { validationRule: 'Between 1 And 9' }, { validationRule: '<>0' },
      { type: 'text', validationRule: 'In ("A","B")' }, { type: 'text', validationRule: 'Like "A*"' },
      { validationRule: 'Is Not Null' }, { type: 'datetime', validationRule: '<=Date()' },
    ], '[F1] >= [F0]'));
    // a row that passes every rule, with one value changed per attempt (Number fields default to 0, which some rules refuse)
    const base: Record<string, unknown> = { F0: 0.5, F1: 2, F2: 1, F3: 'a', F4: 'abc', F5: 1, F6: '2020-01-01' };
    const ins = (o: Record<string, unknown>) => {
      const row = { ...base, ...o };
      return vdb.execute(`INSERT INTO R (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`, Object.values(row) as never[]);
    };
    await ins({});
    for (const o of [{ F0: 7 }, { F1: 10 }, { F2: 0 }, { F3: 'C' }, { F4: 'B' }, { F5: null }, { F0: 0.9, F1: 0.5 }]) {   // the last: table rule F1 >= F0
      expect(await errNo(ins(o)), JSON.stringify(o)).toBe(3317);
    }
    await ins({ F0: 0.1, F3: null, F4: null });
    await ins({ F6: '2999-01-01' });   // Date() rules stay app-only
    expect(await errNo(vdb.execute('UPDATE R SET F0 = 7 WHERE ID = 1'))).toBe(3317);
    // the rule shows in the SQL; the design reads back with its rules
    const sql = String((await vdb.query("SELECT sql FROM sqlite_master WHERE name = 'R'")).rows[0][0]);
    expect(sql).toContain('"F0" >= 0 AND "F0" <= 1');
    expect(sql).toContain('vdbt.rule');
    expect((await store.get('R'))!.fields[1].validationRule).toBe('>=0 And <=1');
  });

  it('rebuilds a table with rules, and refuses existing data that breaks a new rule', async () => {
    await store.create({ name: 'S', fields: [newField('A', 'number'), newField('B')], indexes: [] });
    await vdb.execute('INSERT INTO S (A, B) VALUES (5, ?)', ['x']);
    const t = (await store.get('S'))!;
    const withRule = { ...t, fields: [{ ...t.fields[0], validationRule: '>=0 And <=1' }, t.fields[1]] };
    const err = String(await store.alter('S', withRule).catch(e => e));
    expect(err).toMatch(/^Error: 3317\|Existing data violates the validation rule '>=0 And <=1' of the field 'A'/);
    expect((await store.get('S'))!.fields[0].validationRule).toBeUndefined();   // nothing changed
    await vdb.execute('UPDATE S SET A = 1');
    await store.alter('S', withRule);
    expect(await errNo(vdb.execute('UPDATE S SET A = 7'))).toBe(3317);
    // an unrelated redesign keeps the rule in the file
    const t2 = (await store.get('S'))!;
    await store.alter('S', { ...t2, fields: [...t2.fields, newField('C')] });
    expect(await errNo(vdb.execute('UPDATE S SET A = 7'))).toBe(3317);
    // dropping the rule lifts it
    const t3 = (await store.get('S'))!;
    await store.alter('S', { ...t3, fields: t3.fields.map(f => { const { validationRule: _r, ...rest } = f; return rest; }) });
    await vdb.execute('UPDATE S SET A = 7');
  });
});
