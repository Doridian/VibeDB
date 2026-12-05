import { describe, expect, it } from 'vitest';
import { DesignModel, designToSql, gridRows, newColumn, newDesign, sqlToDesign, type DesignData, type GridColumn } from '../src/query/design/designModel';
import { criterionSql, fromSql } from '../src/query/design/designToSql';
import type { Relationship } from '../src/schema/relationshipTypes';

const FIELDS: Record<string, string[]> = {
  Customers: ['ID', 'Name', 'City'], Orders: ['ID', 'CustomerID', 'Total', 'Order Date'], Items: ['ID', 'OrderID', 'Qty'],
  Customers_1: ['ID', 'Name', 'City'],
};
const fieldsOf = (a: string) => FIELDS[a] ?? [];

/** A design from table names, joins ("A.f=B.g", optional type prefix "2:") and columns. */
function design(tables: string[], cols: Partial<GridColumn>[] = [], joins: string[] = [], over: Partial<DesignData> = {}): DesignData {
  return {
    ...newDesign(),
    tables: tables.map(t => ({ source: t.split(' as ')[0], alias: t.split(' as ')[1] ?? t, x: 0, y: 0, width: 150, height: 0 })),
    joins: joins.map(j => {
      const [type, rest] = /^\d:/.test(j) ? [Number(j[0]), j.slice(2)] : [1, j];
      const [l, r] = rest.split('=');
      return { left: l.split('.')[0], leftField: l.split('.')[1], right: r.split('.')[0], rightField: r.split('.')[1], type: type as 1 | 2 | 3 };
    }),
    columns: cols.map(c => ({ ...newColumn(), ...c })),
    ...over,
  };
}
const col = (table: string, field: string, over: Partial<GridColumn> = {}): Partial<GridColumn> => ({ table, field, ...over });

describe('designToSql: select', () => {
  it('writes fields, one table, criteria and sort', () => {
    const d = design(['Customers'], [col('Customers', 'Name', { sort: 'Ascending', criteria: ['Like "A*"'] }), col('Customers', 'City', { show: false, criteria: ['Berlin'.replace(/^/, '"') + '"'] })]);
    expect(designToSql(d)).toBe('SELECT Customers.Name\nFROM Customers\nWHERE Customers.Name Like "A*" AND Customers.City = "Berlin"\nORDER BY Customers.Name;');
  });

  it('is empty without fields, and ignores blank columns', () => {
    expect(designToSql(design(['Customers']))).toBe('');
    expect(designToSql(design(['Customers'], [{}, col('Customers', 'ID'), {}]))).toBe('SELECT Customers.ID\nFROM Customers;');
  });

  it('brackets names with spaces, in tables and fields', () => {
    const d = design(['Order Details'], [col('Order Details', 'Unit Price'), col('Order Details', '*')]);
    expect(designToSql(d)).toBe('SELECT [Order Details].[Unit Price], [Order Details].*\nFROM [Order Details];');
  });

  it('puts expressions and aliases in as typed', () => {
    const d = design(['Orders'], [{ field: 'Tax: Orders.Total * 0.2' }, col('Orders', 'Total', { field: 'Amount: Total' }), { field: '[Order Date]' }]);
    expect(designToSql(d)).toBe('SELECT Orders.Total * 0.2 AS Tax, Orders.Total AS Amount, [Order Date]\nFROM Orders;');
  });

  it('ANDs criteria of one row and ORs the rows', () => {
    const d = design(['Orders'], [col('Orders', 'Total', { criteria: ['>100', '<5'] }), col('Orders', 'CustomerID', { criteria: ['1', ''] })]);
    expect(designToSql(d)).toContain('WHERE Orders.Total > 100 AND Orders.CustomerID = 1 OR Orders.Total < 5');
  });

  it('completes criteria: Like, Between, Is Null, In, Date(), parameters, Not', () => {
    expect(criterionSql('x', 'Like "A*"')).toBe('x Like "A*"');
    expect(criterionSql('x', 'Between 1 And 5')).toBe('x Between 1 And 5');
    expect(criterionSql('x', 'Is Null')).toBe('x Is Null');
    expect(criterionSql('x', 'Null')).toBe('x Is Null');
    expect(criterionSql('x', 'Is Not Null')).toBe('x Is Not Null');
    expect(criterionSql('x', 'In("a","b")')).toBe('x In("a","b")');
    expect(criterionSql('x', '>Date()')).toBe('x > Date()');
    expect(criterionSql('x', '<>"A"')).toBe('x <> "A"');
    expect(criterionSql('x', '[Enter City]')).toBe('x = [Enter City]');
    expect(criterionSql('x', 'Not "A"')).toBe('x <> "A"');
    expect(criterionSql('x', 'Not Like "A*"')).toBe('x Not Like "A*"');
    expect(criterionSql('x', '5')).toBe('x = 5');
  });

  it('splits Or / And inside one criterion, keeping Between ... And together', () => {
    expect(criterionSql('x', '"A" Or "B"')).toBe('(x = "A" OR x = "B")');
    expect(criterionSql('x', '>1 And <5')).toBe('x > 1 AND x < 5');
    expect(criterionSql('x', 'Between 1 And 5 Or 9')).toBe('(x Between 1 And 5 OR x = 9)');
    expect(criterionSql('x', '"a and b"')).toBe('x = "a and b"');
  });

  it('DISTINCT and TOP', () => {
    const cols = [col('Orders', 'Total', { sort: 'Descending' })];
    expect(designToSql(design(['Orders'], cols, [], { unique: true }))).toMatch(/^SELECT DISTINCT Orders.Total/);
    expect(designToSql(design(['Orders'], cols, [], { top: '5' }))).toMatch(/^SELECT TOP 5 Orders.Total/);
    expect(designToSql(design(['Orders'], cols, [], { top: '25%', unique: true }))).toMatch(/^SELECT DISTINCT TOP 25 PERCENT Orders.Total/);
  });

  it('orders by grid order, hidden fields too', () => {
    const d = design(['Orders'], [col('Orders', 'Total', { sort: 'Descending' }), col('Orders', 'ID', { show: false, sort: 'Ascending' })]);
    expect(designToSql(d)).toMatch(/ORDER BY Orders.Total DESC, Orders.ID;$/);
  });
});

describe('designToSql: joins', () => {
  it('writes inner, left and right joins with the all-rows table on the right side', () => {
    const t = ['Customers', 'Orders'];
    expect(fromSql(design(t, [], ['Customers.ID=Orders.CustomerID']))).toBe('Customers INNER JOIN Orders ON Customers.ID = Orders.CustomerID');
    expect(fromSql(design(t, [], ['2:Customers.ID=Orders.CustomerID']))).toBe('Customers LEFT JOIN Orders ON Customers.ID = Orders.CustomerID');
    expect(fromSql(design(t, [], ['3:Customers.ID=Orders.CustomerID']))).toBe('Customers RIGHT JOIN Orders ON Customers.ID = Orders.CustomerID');
  });

  it('flips LEFT / RIGHT when the first table is the right side of the join', () => {
    expect(fromSql(design(['Orders', 'Customers'], [], ['2:Customers.ID=Orders.CustomerID']))).toBe('Orders RIGHT JOIN Customers ON Customers.ID = Orders.CustomerID');
  });

  it('nests three tables in parentheses and ANDs fields of one join', () => {
    const d = design(['Customers', 'Orders', 'Items'], [], ['Customers.ID=Orders.CustomerID', '2:Orders.ID=Items.OrderID', 'Customers.City=Orders.Total']);
    expect(fromSql(d)).toBe('(Customers INNER JOIN Orders ON Customers.ID = Orders.CustomerID AND Customers.City = Orders.Total) LEFT JOIN Items ON Orders.ID = Items.OrderID');
  });

  it('unjoined tables are listed with commas; aliases use AS', () => {
    expect(fromSql(design(['Customers', 'Orders']))).toBe('Customers, Orders');
    const d = design(['Customers', 'Customers as Customers_1'], [], ['Customers.ID=Customers_1.ID']);
    expect(fromSql(d)).toBe('Customers INNER JOIN Customers AS Customers_1 ON Customers.ID = Customers_1.ID');
  });
});

describe('designToSql: totals', () => {
  it('groups, aggregates with Jet names, and puts criteria of aggregates in HAVING and Where columns in WHERE', () => {
    const d = design(['Customers', 'Orders'], [
      col('Customers', 'Name'),
      col('Orders', 'Total', { total: 'Sum', criteria: ['>100'], sort: 'Descending' }),
      col('Orders', 'Order Date', { total: 'Where', show: false, criteria: ['>#1/1/2000#'] }),
      col('Customers', 'City', { show: false, criteria: ['"Berlin"'] }),
    ], ['Customers.ID=Orders.CustomerID'], { totals: true });
    expect(designToSql(d)).toBe([
      'SELECT Customers.Name, Sum(Orders.Total) AS SumOfTotal',
      'FROM Customers INNER JOIN Orders ON Customers.ID = Orders.CustomerID',
      'WHERE Orders.[Order Date] > #1/1/2000#',
      'GROUP BY Customers.Name, Customers.City',
      'HAVING Sum(Orders.Total) > 100 AND Customers.City = "Berlin"',
      'ORDER BY SumOfTotal DESC;'].join('\n'));
  });

  it('uses an explicit alias, Count(*) and an Expression total', () => {
    const d = design(['Orders'], [{ field: 'N: *', total: 'Count' }, { field: 'Twice: Sum(Total) * 2', total: 'Expression' }], [], { totals: true });
    expect(designToSql(d)).toBe('SELECT Count(*) AS N, Sum(Total) * 2 AS Twice\nFROM Orders;');
  });

  it('ignores the Total row when Totals is off', () => {
    const d = design(['Orders'], [col('Orders', 'Total', { total: 'Sum' })]);
    expect(designToSql(d)).toBe('SELECT Orders.Total\nFROM Orders;');
  });
});

describe('designToSql: other query types', () => {
  it('crosstab', () => {
    const d = design(['Customers', 'Orders'], [
      col('Customers', 'Name', { crosstab: 'Row Heading', sort: 'Ascending' }),
      col('Orders', 'Order Date', { field: 'Year: Format([Order Date], "yyyy")', table: '', crosstab: 'Column Heading' }),
      col('Orders', 'Total', { crosstab: 'Value', total: 'Sum' }),
      col('Customers', 'City', { total: 'Where', criteria: ['"Berlin"'] }),
    ], ['Customers.ID=Orders.CustomerID'], { kind: 'crosstab' });
    expect(designToSql(d)).toBe([
      'TRANSFORM Sum(Orders.Total) AS SumOfTotal',
      'SELECT Customers.Name',
      'FROM Customers INNER JOIN Orders ON Customers.ID = Orders.CustomerID',
      'WHERE Customers.City = "Berlin"',
      'GROUP BY Customers.Name',
      'ORDER BY Customers.Name',
      'PIVOT Format([Order Date], "yyyy");'].join('\n'));
  });

  it('an incomplete crosstab is empty', () => {
    expect(designToSql(design(['Orders'], [col('Orders', 'Total', { crosstab: 'Value' })], [], { kind: 'crosstab' }))).toBe('');
  });

  it('make-table', () => {
    const d = design(['Customers'], [col('Customers', '*')], [], { kind: 'maketable', target: 'Copy of Customers' });
    expect(designToSql(d)).toBe('SELECT Customers.*\nINTO [Copy of Customers]\nFROM Customers;');
  });

  it('update with joins and criteria', () => {
    const d = design(['Customers', 'Orders'], [
      col('Orders', 'Total', { updateTo: 'Orders.Total * 1.1' }), col('Customers', 'City', { criteria: ['"Berlin"'] })],
    ['Customers.ID=Orders.CustomerID'], { kind: 'update' });
    expect(designToSql(d)).toBe('UPDATE Customers INNER JOIN Orders ON Customers.ID = Orders.CustomerID\nSET Orders.Total = Orders.Total * 1.1\nWHERE Customers.City = "Berlin";');
    expect(designToSql({ ...d, columns: [d.columns[1]] })).toBe('');
  });

  it('append names the target fields', () => {
    const d = design(['Customers'], [col('Customers', 'Name', { appendTo: 'Name' }), col('Customers', 'City', { appendTo: 'Home City', criteria: ['"X"'] }), col('Customers', 'ID', { criteria: ['>5'] })],
      [], { kind: 'append', target: 'Archive' });
    expect(designToSql(d)).toBe('INSERT INTO Archive (Name, [Home City])\nSELECT Customers.Name, Customers.City\nFROM Customers\nWHERE Customers.City = "X" AND Customers.ID > 5;');
    expect(designToSql({ ...d, target: '' })).toBe('');
  });

  it('delete', () => {
    const d = design(['Orders'], [col('Orders', '*', { total: 'From' }), col('Orders', 'Total', { total: 'Where', criteria: ['<10', '>1000'] })], [], { kind: 'delete' });
    expect(designToSql(d)).toBe('DELETE Orders.*\nFROM Orders\nWHERE Orders.Total < 10 OR Orders.Total > 1000;');
  });
});

describe('sqlToDesign', () => {
  /** SQL the generator writes survives SQL -> design -> SQL unchanged. */
  const roundTrip = (sql: string) => {
    const d = sqlToDesign(sql);
    expect(d, sql).not.toBeNull();
    expect(designToSql(d!)).toBe(sql);
    return d!;
  };

  it('round-trips what designToSql writes', () => {
    const designs: DesignData[] = [
      design(['Customers'], [col('Customers', 'Name', { sort: 'Ascending', criteria: ['Like "A*"'] }), col('Customers', 'City', { show: false, criteria: ['"Berlin"', '"Paris"'] })]),
      design(['Customers', 'Orders', 'Items'], [col('Customers', 'Name'), col('Items', 'Qty', { criteria: ['Between 1 And 5'] })],
        ['Customers.ID=Orders.CustomerID', '2:Orders.ID=Items.OrderID']),
      design(['Orders'], [{ field: 'Tax: Orders.Total * 0.2' }, col('Orders', 'Order Date', { criteria: ['>Date()'] }), col('Orders', 'ID', { criteria: ['Is Null'] })]),
      design(['Orders'], [col('Orders', 'Total', { criteria: ['"A" Or "B"'] }), col('Orders', 'ID', { criteria: ['In(1,2)'] })], [], { unique: true, top: '10%' }),
      design(['Customers', 'Orders'], [col('Customers', 'Name'), col('Orders', 'Total', { total: 'Sum', criteria: ['>100'], sort: 'Descending' }),
        col('Orders', 'Order Date', { total: 'Where', show: false, criteria: ['>#1/1/2000#'] })], ['Customers.ID=Orders.CustomerID'], { totals: true }),
      design(['Customers'], [col('Customers', '*')], [], { kind: 'maketable', target: 'Copy' }),
      design(['Customers', 'Orders'], [col('Orders', 'Total', { updateTo: 'Orders.Total * 1.1' }), col('Customers', 'City', { criteria: ['"Berlin"'] })], ['Customers.ID=Orders.CustomerID'], { kind: 'update' }),
      design(['Customers'], [col('Customers', 'Name', { appendTo: 'Name' })], [], { kind: 'append', target: 'Archive' }),
      design(['Orders'], [col('Orders', '*', { total: 'From' }), col('Orders', 'Total', { total: 'Where', criteria: ['<10', '>1000'] })], [], { kind: 'delete' }),
      design(['Customers', 'Orders'], [
        col('Customers', 'Name', { crosstab: 'Row Heading' }), col('Orders', 'ID', { crosstab: 'Column Heading' }), col('Orders', 'Total', { crosstab: 'Value', total: 'Sum' })],
      ['Customers.ID=Orders.CustomerID'], { kind: 'crosstab' }),
    ];
    for (const d of designs) roundTrip(designToSql(d));
  });

  it('gives back the same grid for what it generated', () => {
    const d = design(['Customers', 'Orders'], [
      col('Customers', 'Name', { sort: 'Ascending' }),
      col('Orders', 'Total', { total: 'Sum', criteria: ['>100', '<5'] }),
      col('Orders', 'Order Date', { total: 'Where', show: false, criteria: ['Between 1 And 5'] }),
    ], ['Customers.ID=Orders.CustomerID'], { totals: true, unique: true, top: '5' });
    const back = sqlToDesign(designToSql(d))!;
    expect(back.columns).toEqual(d.columns);
    expect(back.joins).toEqual(d.joins);
    expect(back.tables.map(t => [t.source, t.alias])).toEqual([['Customers', 'Customers'], ['Orders', 'Orders']]);
    expect([back.kind, back.totals, back.unique, back.top]).toEqual(['select', true, true, '5']);
  });

  it('reads hand-written selects: aliases, SELECT *, brackets, lower case, WHERE joins stay criteria-free of ORs', () => {
    const d = sqlToDesign('select c.Name as N, [Order Total] from Customers as c where c.City = "Berlin" order by c.Name desc;')!;
    expect(d.tables).toMatchObject([{ source: 'Customers', alias: 'c' }]);
    expect(d.columns).toMatchObject([
      { table: 'c', field: 'N: Name', sort: 'Descending' }, { table: '', field: '[Order Total]' },
      { table: 'c', field: 'City', show: false, criteria: ['"Berlin"'] },
    ]);
    expect(sqlToDesign('SELECT * FROM Orders')!.columns).toMatchObject([{ field: '*', table: '' }]);
  });

  it('reads old-style join syntax variants: JOIN, LEFT OUTER JOIN, reversed ON, parenthesised ON', () => {
    const d = sqlToDesign('SELECT A.x FROM A JOIN B ON (B.a = A.id) LEFT OUTER JOIN C ON B.id = C.b')!;
    expect(d.joins).toEqual([
      { left: 'A', leftField: 'id', right: 'B', rightField: 'a', type: 1 },
      { left: 'B', leftField: 'id', right: 'C', rightField: 'b', type: 2 },
    ]);
  });

  it('reads criteria with OR groups, parenthesised alternatives of one field and AND of one field', () => {
    const d = sqlToDesign('SELECT * FROM T WHERE (T.a = 1 OR T.a = 2) AND T.b > 1 AND T.b < 5 OR T.c Like "x*"')!;
    expect(d.columns.slice(1)).toMatchObject([
      { field: 'a', criteria: ['1 Or 2'] }, { field: 'b', criteria: ['>1 And <5'] }, { field: 'c', criteria: ['', 'Like "x*"'] },
    ]);
  });

  it('reads aggregates without aliases and with', () => {
    const d = sqlToDesign('SELECT T.g, Count(T.id) AS N, Avg(T.v) FROM T GROUP BY T.g')!;
    expect(d.totals).toBe(true);
    expect(d.columns).toMatchObject([
      { field: 'g', total: 'Group By' }, { field: 'N: id', total: 'Count' }, { field: 'v', total: 'Avg' },
    ]);
  });

  it('reads hand-written update, delete (both forms), insert-select and select-into', () => {
    expect(sqlToDesign('UPDATE T SET T.a = 1, b = b + 1 WHERE T.c = 2')!.columns).toMatchObject([
      { field: 'a', updateTo: '1' }, { field: 'b', updateTo: 'b + 1' }, { field: 'c', criteria: ['2'] }]);
    expect(designToSql(sqlToDesign('DELETE * FROM T WHERE c = 1')!)).toBe('DELETE T.*\nFROM T\nWHERE c = 1;');
    expect(designToSql(sqlToDesign('DELETE T.* FROM T')!)).toBe('DELETE T.*\nFROM T;');
    const ins = sqlToDesign('INSERT INTO Dest (x, y) SELECT S.a, S.b FROM S')!;
    expect(ins).toMatchObject({ kind: 'append', target: 'Dest' });
    expect(ins.columns.map(c => c.appendTo)).toEqual(['x', 'y']);
    expect(sqlToDesign('SELECT a INTO Newt FROM S')).toMatchObject({ kind: 'maketable', target: 'Newt' });
  });

  it('reads a hand-written crosstab', () => {
    const d = sqlToDesign('TRANSFORM Sum(Amount) SELECT Region FROM Sales GROUP BY Region PIVOT Year')!;
    expect(d.kind).toBe('crosstab');
    expect(d.columns).toMatchObject([
      { field: 'Region', crosstab: 'Row Heading' }, { field: 'Year', crosstab: 'Column Heading' }, { field: 'Amount', crosstab: 'Value', total: 'Sum' }]);
  });

  it('returns null for what the grid cannot show', () => {
    for (const sql of [
      'SELECT a FROM T UNION SELECT a FROM U',
      'SELECT a FROM (SELECT a FROM T) AS S',
      'SELECT a FROM A INNER JOIN B ON A.x > B.y',
      'SELECT a FROM T WHERE a = 1 AND (b = 1 OR c = 2)',
      'SELECT a FROM T WHERE Not a',
      'INSERT INTO T VALUES (1)',
      'SELECT a FROM T WHERE "unterminated',
      'TRANSFORM Sum(x) SELECT a FROM T GROUP BY a PIVOT b IN ("p","q")',
      'garbage',
      '',
    ]) expect(sqlToDesign(sql), sql).toBeNull();
  });

  it('keeps a subquery in WHERE as criteria text', () => {
    const d = sqlToDesign('SELECT * FROM T WHERE id IN (SELECT id FROM U)')!;
    expect(d.columns[1]).toMatchObject({ field: 'id', criteria: ['IN (SELECT id FROM U)'] });
  });
});

describe('DesignModel', () => {
  const rel = (over: Partial<Relationship> = {}): Relationship => ({
    name: 'CustomersOrders', table: 'Customers', foreignTable: 'Orders', fields: [{ field: 'ID', foreignField: 'CustomerID' }],
    enforce: true, cascadeUpdate: false, cascadeDelete: false, joinType: 1, ...over,
  });

  it('adds tables without overlap, as Customers_1 for a second copy', () => {
    const m = new DesignModel();
    const a = m.addTable('Customers', 3), b = m.addTable('Orders', 4), c = m.addTable('Customers', 3);
    expect([a.alias, b.alias, c.alias]).toEqual(['Customers', 'Orders', 'Customers_1']);
    expect(new Set([a, b, c].map(t => `${t.x},${t.y}`)).size).toBe(3);
    expect(m.dirty).toBe(true);
  });

  it('joins a new table to related ones with the relationship join type and every field pair', () => {
    const m = new DesignModel();
    m.addTable('Customers', 3);
    const orders = m.addTable('Orders', 4);
    m.autoJoin([rel({ joinType: 2, fields: [{ field: 'ID', foreignField: 'CustomerID' }, { field: 'City', foreignField: 'Total' }] })], orders);
    expect(m.data.joins).toEqual([
      { left: 'Customers', leftField: 'ID', right: 'Orders', rightField: 'CustomerID', type: 2 },
      { left: 'Customers', leftField: 'City', right: 'Orders', rightField: 'Total', type: 2 },
    ]);
    const copy = m.addTable('Customers', 3);
    m.autoJoin([rel()], copy);
    expect(m.data.joins).toHaveLength(3);
    expect(m.data.joins[2]).toMatchObject({ left: 'Customers_1', right: 'Orders' });
  });

  it('joins when the added table is the primary side', () => {
    const m = new DesignModel();
    m.addTable('Orders', 4);
    const c = m.addTable('Customers', 3);
    m.autoJoin([rel()], c);
    expect(m.data.joins[0]).toMatchObject({ left: 'Customers', right: 'Orders' });
  });

  it('does not add the same join twice (in either direction) or a join to itself', () => {
    const m = new DesignModel();
    m.addTable('A', 1); m.addTable('B', 1);
    expect(m.addJoin({ left: 'A', leftField: 'x', right: 'B', rightField: 'y', type: 1 })).toBe(true);
    expect(m.addJoin({ left: 'B', leftField: 'y', right: 'A', rightField: 'x', type: 1 })).toBe(false);
    expect(m.addJoin({ left: 'A', leftField: 'x', right: 'A', rightField: 'y', type: 1 })).toBe(false);
  });

  it('removing a table removes its joins and grid columns', () => {
    const m = new DesignModel();
    m.addTable('Customers', 3); m.addTable('Orders', 4);
    m.addJoin({ left: 'Customers', leftField: 'ID', right: 'Orders', rightField: 'CustomerID', type: 1 });
    m.addField('Customers', 'Name'); m.addField('Orders', 'Total');
    m.removeTable('Orders');
    expect(m.data.joins).toEqual([]);
    expect(m.data.columns.map(c => c.field)).toEqual(['Name']);
  });

  it('setField resolves "Table.Field", unique bare names, expressions and aliases', () => {
    const m = new DesignModel();
    m.addTable('Customers', 3); m.addTable('Orders', 4);
    m.setField(0, 'orders.total', fieldsOf);
    m.setField(1, 'CustomerID', fieldsOf);
    m.setField(2, 'ID', fieldsOf);
    m.setField(3, 'Double: Total * 2', fieldsOf);
    m.setField(4, '[Order Date]', fieldsOf);
    expect(m.data.columns.map(c => [c.table, c.field])).toEqual([
      ['Orders', 'Total'], ['Orders', 'CustomerID'], ['', 'ID'], ['', 'Double: Total * 2'], ['Orders', 'Order Date']]);
    m.setField(0, 'Mine: Customers.Name', fieldsOf);
    expect(m.data.columns[0]).toMatchObject({ table: 'Customers', field: 'Mine: Name' });
    m.setField(1, '', fieldsOf);
    expect(m.data.columns[1]).toMatchObject({ table: '', field: '' });
  });

  it('addField appends after the last used column, or inserts at a position', () => {
    const m = new DesignModel();
    m.addTable('Customers', 3);
    m.addField('Customers', 'ID');
    m.addField('Customers', 'Name');
    m.addField('Customers', 'City', 1);
    expect(m.data.columns.map(c => c.field)).toEqual(['ID', 'City', 'Name']);
    m.insertColumn(1);
    expect(m.data.columns.map(c => c.field)).toEqual(['ID', '', 'City', 'Name']);
    m.deleteColumns([0, 1]);
    expect(m.data.columns.map(c => c.field)).toEqual(['City', 'Name']);
  });

  it('grid rows follow the query type', () => {
    const m = new DesignModel();
    expect(gridRows(m.data)).toEqual(['field', 'table', 'sort', 'show', 'criteria']);
    m.setTotals(true);
    expect(gridRows(m.data)).toEqual(['field', 'table', 'total', 'sort', 'show', 'criteria']);
    m.setKind('update');
    expect(gridRows(m.data)).toEqual(['field', 'table', 'total', 'updateTo', 'criteria']);
    m.setKind('delete');
    expect(gridRows(m.data)).toEqual(['field', 'table', 'total', 'criteria']);
    m.setKind('crosstab');
    expect(gridRows(m.data)).toEqual(['field', 'table', 'total', 'sort', 'crosstab', 'criteria']);
    m.setKind('append', 'T');
    expect(gridRows(m.data)).toEqual(['field', 'table', 'total', 'appendTo', 'sort', 'criteria']);
  });

  it('delete turns fields into Where and * into From; leaving delete resets them', () => {
    const m = new DesignModel();
    m.addTable('Orders', 4);
    m.addField('Orders', '*'); m.addField('Orders', 'Total');
    m.setKind('delete');
    expect(m.data.columns.map(c => c.total)).toEqual(['From', 'Where']);
    m.setKind('select');
    expect(m.data.columns.map(c => c.total)).toEqual(['Group By', 'Group By']);
  });

  it('or rows: at least two, one more than used', () => {
    const m = new DesignModel();
    expect(m.orRows()).toBe(2);
    m.setCriterion(0, 3, 'x');
    expect(m.orRows()).toBe(4);
  });

  it('setTop accepts All, counts and percents only', () => {
    const m = new DesignModel();
    expect(m.setTop('25%')).toBe(true);
    expect(m.data.top).toBe('25%');
    expect(m.setTop('All')).toBe(true);
    expect(m.data.top).toBe('');
    expect(m.setTop('lots')).toBe(false);
  });
});
