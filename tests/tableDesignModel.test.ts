import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { vdbApiOver } from '../src/backend/vdbApi';
import { VdbFile } from '../src/db/vdbFile';
import { SchemaStore } from '../src/schema/schemaStore';
import { fieldIndexed, newField, primaryKey, type TableDef } from '../src/schema/types';
import { DesignModel } from '../src/tableDesign/designModel';
import { generalProps, lookupProps } from '../src/tableDesign/fieldProps';
import { freshTableName, runSave, type SavePrompts } from '../src/tableDesign/saveFlow';
import { NodeSqliteDb } from './support/nodeSqliteDb';

let dir: string;
let vdb: VdbFile;
let store: SchemaStore;

const people = (): TableDef => ({
  name: 'People',
  fields: [
    newField('ID', 'autonumber'),
    { ...newField('Name'), size: 20 },
    { ...newField('Age', 'number'), numberSize: 'integer' },
    newField('Note', 'memo'),
  ],
  indexes: [{ name: 'PrimaryKey', primary: true, unique: true, fields: [{ name: 'ID' }] }],
});

/** Prompts that answer from a script and remember what was asked. */
function prompts(o: Partial<{ name: string | null; key: boolean | null; loss: boolean }> = {}) {
  const log: string[] = [];
  const p: SavePrompts = {
    askName: async s => { log.push(`name:${s}`); return o.name === undefined ? s : o.name; },
    askCreateKey: async () => { log.push('key'); return o.key === undefined ? false : o.key; },
    confirmLoss: async w => { log.push(`loss:${w.length}`); return o.loss ?? true; },
    showProblems: async m => { log.push(`problems:${m.join('|')}`); },
    showError: async e => { log.push(`error:${(e as Error).message}`); },
  };
  return { p, log };
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-design-'));
  vdb = await VdbFile.open(vdbApiOver(new NodeSqliteDb()), path.join(dir, 'T.vdb'));
  store = new SchemaStore(vdb);
});
afterEach(async () => {
  await vdb.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('DesignModel editing', () => {
  it('loads fields with their source names and is clean', () => {
    const m = new DesignModel(people());
    expect(m.fields.map(f => f.sourceName)).toEqual(['ID', 'Name', 'Age', 'Note']);
    expect(m.dirty).toBe(false);
    expect(m.isNew).toBe(false);
  });

  it('adds, inserts, deletes and moves fields', () => {
    const m = new DesignModel(people());
    m.addField('City');
    expect(m.fields.at(-1)).toMatchObject({ name: 'City', sourceName: '' });
    m.insertRows(1, 2);
    expect(m.fields.map(f => f.name)).toEqual(['ID', '', '', 'Name', 'Age', 'Note', 'City']);
    m.deleteFields([1, 2]);
    expect(m.fields.map(f => f.name)).toEqual(['ID', 'Name', 'Age', 'Note', 'City']);
    expect(m.moveFields([3, 4], 1)).toEqual([1, 2]);
    expect(m.fields.map(f => f.name)).toEqual(['ID', 'Note', 'City', 'Name', 'Age']);
    m.moveFields([0], 5);
    expect(m.fields.map(f => f.name)).toEqual(['Note', 'City', 'Name', 'Age', 'ID']);
    expect(m.dirty).toBe(true);
  });

  it('indexes follow renames and deletions', () => {
    const m = new DesignModel(people());
    m.setIndexed(1, 'unique');
    m.setName(0, 'PersonID');
    m.setName(1, 'FullName');
    expect(primaryKey(m.toDef())!.fields).toEqual([{ name: 'PersonID' }]);
    expect(m.indexes.find(i => !i.primary)).toMatchObject({ name: 'FullName', unique: true, fields: [{ name: 'FullName' }] });
    m.deleteFields([1]);
    expect(m.indexes.map(i => i.name)).toEqual(['PrimaryKey']);
  });

  it('toggles primary keys, also over several fields', () => {
    const m = new DesignModel(people());
    m.togglePrimaryKey([1, 2]);
    expect(primaryKey(m.toDef())!.fields.map(f => f.name)).toEqual(['Name', 'Age']);
    expect([...m.keyPositions()]).toEqual([1, 2]);
    m.togglePrimaryKey([1, 2]);
    expect(primaryKey(m.toDef())).toBeUndefined();
    m.togglePrimaryKey([3]);
    m.togglePrimaryKey([0]);   // another field replaces the key
    expect(primaryKey(m.toDef())!.fields).toEqual([{ name: 'ID' }]);
    expect(m.keyBlocked([3])).toBe(true);
  });

  it('maps the Indexed property to single-field indexes', () => {
    const m = new DesignModel(people());
    expect(m.indexed(1)).toBe('no');
    m.setIndexed(1, 'duplicates');
    expect(m.indexed(1)).toBe('duplicates');
    m.setIndexed(1, 'unique');
    expect(fieldIndexed(m.toDef(), 'Name')).toBe('unique');
    expect(m.indexes.filter(i => i.fields[0].name === 'Name')).toHaveLength(1);
    m.setIndexed(1, 'no');
    expect(m.indexed(1)).toBe('no');
    expect(m.indexed(0)).toBe('unique');   // the key
    expect(m.indexedLocked(0)).toBe(true);
    const spec = generalProps(m.fields[0]).find(p => p.id === 'indexed')!;
    expect(spec.write(m, 0, 'No')).toMatch(/primary key/);
  });

  it('keeps compatible properties when the type changes', () => {
    const m = new DesignModel(people());
    m.patch(1, { caption: 'Full name', required: true, description: 'who', defaultValue: '"x"' });
    m.setType(1, 'number');
    expect(m.fields[1]).toMatchObject({ type: 'number', numberSize: 'long', caption: 'Full name', required: true, description: 'who', defaultValue: '0' });
    expect(m.fields[1].size).toBeUndefined();
    m.setType(1, 'yesno');
    expect(m.fields[1]).toMatchObject({ type: 'yesno', format: 'Yes/No', defaultValue: 'No' });
    m.setType(1, 'text');
    expect(m.fields[1]).toMatchObject({ type: 'text', size: 50 });
    expect(m.fields[1].format).toBeUndefined();
  });

  it('lists the properties of each type and validates what is typed', () => {
    const m = new DesignModel(people());
    const ids = (i: number) => generalProps(m.fields[i]).map(p => p.id);
    expect(ids(1)).toEqual(['size', 'format', 'inputMask', 'caption', 'defaultValue', 'validationRule', 'validationText', 'required', 'allowZeroLength', 'indexed']);
    expect(ids(2)).toContain('decimalPlaces');
    expect(ids(0)).not.toContain('defaultValue');
    const size = generalProps(m.fields[1])[0];
    expect(size.write(m, 1, '300')).toMatch(/1 to 255/);
    expect(size.write(m, 1, '30')).toBeNull();
    expect(m.fields[1].size).toBe(30);
    generalProps(m.fields[2]).find(p => p.id === 'numberSize')!.write(m, 2, 'Decimal');
    expect(m.fields[2]).toMatchObject({ numberSize: 'decimal', precision: 18, scale: 0 });
    expect(ids(2)).toEqual(expect.arrayContaining(['numberSize']));
    expect(generalProps(m.fields[2]).map(p => p.id)).toEqual(expect.arrayContaining(['precision', 'scale']));
  });

  it('builds lookup properties', () => {
    const m = new DesignModel(people());
    const control = () => lookupProps(m.fields[1], ['People'])[0];
    expect(lookupProps(m.fields[1], []).map(p => p.id)).toEqual(['displayControl']);
    control().write(m, 1, 'Combo Box');
    const ids = lookupProps(m.fields[1], ['People']).map(p => p.id);
    expect(ids).toContain('listRows');
    const rs = (id: string) => lookupProps(m.fields[1], ['People']).find(p => p.id === id)!;
    rs('rowSourceType').write(m, 1, 'Value List');
    rs('rowSource').write(m, 1, 'A;B');
    rs('limitToList').write(m, 1, 'Yes');
    expect(m.fields[1].lookup).toMatchObject({ displayControl: 'combobox', rowSourceType: 'values', rowSource: 'A;B', limitToList: true });
    control().write(m, 1, 'Text Box');
    expect(m.fields[1].lookup).toBeUndefined();
    expect(lookupProps(m.fields[3], [])).toEqual([]);
  });

  it('reports what keeps a design from saving', () => {
    const m = new DesignModel(people());
    m.addField('');
    m.patch(m.fields.length - 1, { description: 'not blank' });
    m.patch(1, { validationRule: '>>> nonsense (' });
    m.addField('name');
    const text = m.problems().join('\n');
    expect(text).toMatch(/Field 5 has no name/);
    expect(text).toMatch(/Name: VibeDB can't read/);
    expect(text).toMatch(/used more than once/);
  });
});

describe('saving', () => {
  it('a renamed field keeps its data', async () => {
    await store.create(people());
    await vdb.execute("INSERT INTO People (Name, Age) VALUES ('Ann', 30)");
    const m = new DesignModel((await store.get('People'))!);
    m.setName(1, 'FullName');
    const { p, log } = prompts();
    expect(await runSave(m, store, p)).toBe('saved');
    expect(log).toEqual([]);
    const rows = await vdb.query('SELECT FullName, Age FROM People');
    expect(rows.rows).toEqual([['Ann', 30]]);
    expect(m.fields[1].sourceName).toBe('FullName');
    expect(m.dirty).toBe(false);
  });

  it('warns before a type change loses data, and honours No', async () => {
    await store.create(people());
    await vdb.execute("INSERT INTO People (Name, Age) VALUES ('Ann', 30)");
    const m = new DesignModel((await store.get('People'))!);
    m.setType(1, 'number');
    const no = prompts({ loss: false });
    expect(await runSave(m, store, no.p)).toBe('cancelled');
    expect(no.log).toEqual(['loss:1']);
    expect((await vdb.query('SELECT Name FROM People')).rows).toEqual([['Ann']]);
    const yes = prompts({ loss: true });
    expect(await runSave(m, store, yes.p)).toBe('saved');
    expect((await vdb.query('SELECT Name FROM People')).rows).toEqual([[null]]);
  });

  it('deleting a field with data warns, and the column is gone afterwards', async () => {
    await store.create(people());
    await vdb.execute("INSERT INTO People (Name, Age) VALUES ('Ann', 30)");
    const m = new DesignModel((await store.get('People'))!);
    m.deleteFields([2]);
    const { p, log } = prompts();
    expect(await runSave(m, store, p)).toBe('saved');
    expect(log).toEqual(['loss:1']);
    expect((await store.get('People'))!.fields.map(f => f.name)).toEqual(['ID', 'Name', 'Note']);
  });

  it('saves the Indexed property and descriptive-only changes', async () => {
    await store.create(people());
    const m = new DesignModel((await store.get('People'))!);
    m.setIndexed(1, 'unique');
    m.patch(1, { caption: 'Who' });
    m.description = 'All people';
    expect(await runSave(m, store, prompts().p)).toBe('saved');
    const back = (await store.get('People'))!;
    expect(fieldIndexed(back, 'Name')).toBe('unique');
    expect(back.fields[1].caption).toBe('Who');
    expect(back.description).toBe('All people');
  });

  it('a new table asks for a name; the key question answered Yes adds an ID', async () => {
    await store.create({ name: 'Table1', fields: [newField('x')], indexes: [] });
    expect(await freshTableName(store)).toBe('Table2');
    const m = new DesignModel(null);
    m.addField('Title');
    const { p, log } = prompts({ key: true, name: 'Books' });
    expect(await runSave(m, store, p)).toBe('saved');
    expect(log).toEqual(['name:Table2', 'key']);
    const back = (await store.get('Books'))!;
    expect(back.fields.map(f => f.name)).toEqual(['ID', 'Title']);
    expect(primaryKey(back)!.fields).toEqual([{ name: 'ID' }]);
    expect(m.isNew).toBe(false);
    expect(m.name).toBe('Books');
  });

  it('answered No it stays without a key, and an existing AutoNumber becomes the key', async () => {
    const m = new DesignModel(null);
    m.addField('Title');
    expect(await runSave(m, store, prompts({ key: false, name: 'NoKey' }).p)).toBe('saved');
    expect(primaryKey((await store.get('NoKey'))!)).toBeUndefined();

    const m2 = new DesignModel(null);
    m2.addField('Num', 'autonumber');
    m2.addField('Title');
    expect(await runSave(m2, store, prompts({ key: true, name: 'Auto' }).p)).toBe('saved');
    const back = (await store.get('Auto'))!;
    expect(back.fields.map(f => f.name)).toEqual(['Num', 'Title']);
    expect(primaryKey(back)!.fields).toEqual([{ name: 'Num' }]);
  });

  it('Cancel on a question saves nothing; a taken or bad name asks again', async () => {
    const m = new DesignModel(null);
    m.addField('Title');
    expect(await runSave(m, store, prompts({ key: null }).p)).toBe('cancelled');
    expect(await runSave(m, store, prompts({ name: null }).p)).toBe('cancelled');
    expect(await store.tableNames()).toEqual([]);

    await store.create({ name: 'Taken', fields: [newField('x')], indexes: [] });
    const names = ['taken', 'a.b', 'Fine'];
    const { p, log } = prompts();
    p.askName = async () => names.shift()!;
    expect(await runSave(m, store, p)).toBe('saved');
    expect(log.filter(l => l.startsWith('problems')).length).toBe(2);
    expect(await store.tableNames()).toEqual(['Fine', 'Taken']);
  });

  it('shows problems and keeps the table untouched', async () => {
    await store.create(people());
    const m = new DesignModel((await store.get('People'))!);
    m.addField('Age');
    const { p, log } = prompts();
    expect(await runSave(m, store, p)).toBe('failed');
    expect(log[0]).toMatch(/used more than once/);
  });

  it('ignores empty rows between fields and does not count them as changes', () => {
    const m = new DesignModel(people());
    m.padTo(6);
    expect(m.fields.length).toBe(7);
    expect(m.dirty).toBe(false);
    expect(m.problems()).toEqual([]);
    m.patch(6, { name: 'Late' });
    expect(m.dirty).toBe(true);
    m.stripBlankRows();
    expect(m.fields.map(f => f.name).includes('Late')).toBe(true);
    expect(m.fields.every(f => f.name)).toBe(true);
  });

  it('checks values while they are typed', () => {
    const m = new DesignModel(people());
    const size = generalProps(m.fields[1]).find(p => p.id === 'size')!;
    expect(size.check!('300', m, 1)).toMatch(/Field Size/);
    expect(size.check!('abc', m, 1)).toMatch(/whole number/);
    expect(size.check!('40', m, 1)).toBeNull();
    expect(size.write(m, 1, '300')).toMatch(/Field Size/);
    const rule = generalProps(m.fields[1]).find(p => p.id === 'validationRule')!;
    expect(rule.check!('>>> nonsense (', m, 1)).toBeTruthy();
    expect(rule.write(m, 1, '>>> nonsense (')).toBeTruthy();
    expect(rule.check!('', m, 1)).toBeNull();
    const dflt = generalProps(m.fields[1]).find(p => p.id === 'defaultValue')!;
    expect(dflt.check!('"abc', m, 1)).toMatch(/quotation/);
    expect(dflt.check!('Left("a", 1)', m, 1)).toBeNull();
    m.setType(1, 'number');
    m.patch(1, { numberSize: 'decimal', precision: 10, scale: 2 });
    const scale = generalProps(m.fields[1]).find(p => p.id === 'scale')!;
    expect(scale.check!('11', m, 1)).toMatch(/Precision/);
    expect(scale.check!('4', m, 1)).toBeNull();
  });

  it('allows Indexed for Memo and Hyperlink and a Lookup tab for more types', () => {
    for (const type of ['memo', 'hyperlink'] as const) {
      expect(generalProps({ name: 'x', type }).some(p => p.id === 'indexed')).toBe(true);
    }
    for (const type of ['currency', 'datetime', 'number', 'yesno'] as const) {
      expect(lookupProps({ name: 'x', type }, []).length).toBeGreaterThan(0);
    }
    expect(lookupProps({ name: 'x', type: 'memo' }, [])).toEqual([]);
  });
});
