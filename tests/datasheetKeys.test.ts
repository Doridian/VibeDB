import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import initSqlJs from 'sql.js';
import type { DatabaseApi } from '@vb/backend/backend';
import { vdbApiOver } from '../src/backend/vdbApi';
import { VdbFile } from '../src/db/vdbFile';
import { SchemaStore } from '../src/schema/schemaStore';
import { newField } from '../src/schema/types';
import { openDatasheet, type Datasheet } from '../src/datasheet/datasheet';
import { DatasheetData } from '../src/datasheet/datasheetData';
import { SqlJsDb, SqlJsStore } from '../src/dev/sqljsDb';
import { NodeSqliteDb } from './support/nodeSqliteDb';

const SQL = await initSqlJs();
let dir: string;
let vdb: VdbFile;
let store: SchemaStore;
let host: HTMLElement | null = null;
let ds: Datasheet;
const errors: unknown[] = [];
const editor = () => ds.win.el.querySelector<HTMLTextAreaElement>('.ds-editor')!;
const key = (k: string, o: KeyboardEventInit = {}) => editor().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 0)); };
const pos = () => ds.win.el.querySelector<HTMLInputElement>('.ds-nav-pos')!.value;
const curCell = () => { const c = ds.win.el.querySelector<HTMLElement>('.ds-cell.current')!; return [c.dataset.row, c.dataset.col]; };

describe('datasheet keyboard', () => {
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-dskeys-'));
    vdb = await VdbFile.open(vdbApiOver(new NodeSqliteDb()), path.join(dir, 'T.vdb'));
    store = new SchemaStore(vdb);
    await store.create({
      name: 'P', fields: [newField('ID', 'autonumber'), { ...newField('A'), size: 20 }, { ...newField('B'), size: 20 }],
      indexes: [{ name: 'PrimaryKey', primary: true, unique: true, fields: [{ name: 'ID' }] }],
    });
    await vdb.execute("INSERT INTO P (A, B) VALUES ('a1', 'b1'), ('a2', 'b2'), ('a3', 'b3')");
    host = document.createElement('div');
    document.body.append(host);
    errors.length = 0;
    ds = await openDatasheet({ mdiHost: host, vdb, schema: store, table: 'P', offset: 0, onError: e => errors.push(e) });
  });
  afterEach(async () => {
    host?.remove();
    await vdb.close();
    fs.rmSync(dir, { recursive: true, force: true });
    expect(errors).toEqual([]);
  });

  it('Ctrl+End goes to the last field of the last record, Ctrl+Home back to the first', async () => {
    key('End', { ctrlKey: true });
    await settle();
    expect(curCell()).toEqual(['2', '2']);
    expect(pos()).toBe('3');
    key('Home', { ctrlKey: true });
    await settle();
    expect(curCell()).toEqual(['0', '0']);
  });

  it('keeps keys typed while a move is still saving', async () => {
    key('Tab'); await settle();   // A of record 1
    editor().value = 'new1';
    editor().dispatchEvent(new Event('input', { bubbles: true }));
    // Down saves the record and moves; the keys come before that has finished
    key('ArrowDown');
    for (const c of 'xyz') key(c);
    await settle();
    expect(curCell()).toEqual(['1', '1']);
    expect(editor().value).toBe('xyz');
    expect((await vdb.query('SELECT A FROM P ORDER BY ID')).rows.map(r => r[0])).toEqual(['new1', 'a2', 'a3']);
  });
});

describe.each([
  ['node:sqlite', (): { api: DatabaseApi; path: string } => ({ api: new NodeSqliteDb(), path: path.join(dir, 'W.vdb') })],
  ['sql.js', (): { api: DatabaseApi; path: string } => ({ api: new SqlJsDb(new SqlJsStore(SQL, false)), path: '/dev/w/W.vdb' })],
])('WITHOUT ROWID inserts on %s', (_n, make) => {
  it('finds the key the database chose', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-dsw-'));
    const b = make();
    const v = await VdbFile.open(vdbApiOver(b.api), b.path);
    try {
      await v.execute("CREATE TABLE W (K TEXT PRIMARY KEY DEFAULT 'dflt', V TEXT) WITHOUT ROWID");
      const d = await DatasheetData.open(v, new SchemaStore(v), 'W');
      expect(d.readOnly).toBe(false);
      const row = await d.insert({ K: null, V: 'x' });
      expect(d.keyOf(row)).toEqual(['dflt']);
      await d.update(row, { V: 'y' });
      expect((await v.query('SELECT V FROM W')).rows[0][0]).toBe('y');
    } finally {
      await v.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
