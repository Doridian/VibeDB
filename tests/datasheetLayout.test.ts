import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { vdbApiOver } from '../src/backend/vdbApi';
import { VdbFile } from '../src/db/vdbFile';
import { SchemaStore } from '../src/schema/schemaStore';
import { newField } from '../src/schema/types';
import { NodeSqliteDb } from './support/nodeSqliteDb';

let dir: string;
let vdb: VdbFile;
let store: SchemaStore;

describe('Datasheet layout is saved with the table', () => {
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdb-lay-'));
    vdb = await VdbFile.open(vdbApiOver(new NodeSqliteDb()), path.join(dir, 'T.vdb'));
    store = new SchemaStore(vdb);
    await store.create({ name: 'T', fields: [newField('A'), newField('B'), newField('C')], indexes: [] });
  });
  afterEach(async () => { await vdb.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('persists and follows renames and deletes', async () => {
    await store.saveDatasheetLayout('T', { widths: { A: 100, B: 50 }, hidden: ['B'], frozen: ['C'] });
    const t = (await store.get('T'))!;
    expect(t.datasheet).toEqual({ widths: { A: 100, B: 50 }, hidden: ['B'], frozen: ['C'] });
    // the design view hands back a def without the layout: it is kept, following the renamed field
    const next = { ...t, datasheet: undefined, fields: [{ ...t.fields[0], name: 'A2', sourceName: 'A' }, t.fields[2]] };
    await store.alter('T', next, { force: true });
    expect((await store.get('T'))!.datasheet).toEqual({ widths: { A2: 100 }, hidden: [], frozen: ['C'] });
    await store.rename('T', 'U');
    expect((await store.get('U'))!.datasheet?.frozen).toEqual(['C']);
    await store.saveProperties({ ...(await store.get('U'))!, datasheet: undefined, description: 'x' });
    expect((await store.get('U'))!.datasheet?.frozen).toEqual(['C']);
  });
});
