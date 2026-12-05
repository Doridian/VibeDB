import { describe, expect, it } from 'vitest';
import { queryTypeOf, renameInJet, selectInfo, translate } from '../src/query/jetSql';

const sql = (jet: string, params?: string[]) => translate(jet, { params }).sql;

describe('jetSql', () => {
  it('translates names, literals and operators', () => {
    expect(sql('SELECT Customers.[Last Name] & ", " & First AS [Full Name] FROM Customers WHERE City = "Bern" AND Active = True;'))
      .toBe(`SELECT [Customers].[Last Name] || ', ' || [First] AS [Full Name] FROM [Customers] WHERE [City] = 'Bern' COLLATE NOCASE AND [Active] = 1`);
    expect(sql('SELECT * FROM Orders WHERE OrderDate >= #1/31/2026# AND Qty Mod 2 = 0')).toBe(`SELECT * FROM [Orders] WHERE [OrderDate] >= '2026-01-31' AND [Qty] % 2 = 0`);
    expect(sql("SELECT Orders!Amount FROM Orders WHERE Note Like 'it''s*'")).toBe(`SELECT [Orders].[Amount] FROM [Orders] WHERE [Note] LIKE 'it''s%'`);
    expect(sql('SELECT DISTINCTROW Name FROM T WHERE Code Like "A?_1*"')).toBe(`SELECT DISTINCT [Name] FROM [T] WHERE [Code] LIKE 'A_\\_1%' ESCAPE '\\'`);
  });

  it('translates functions', () => {
    expect(sql('SELECT IIf(Qty > 10, "Many", "Few"), Nz(Price), Left(Name, 3), Mid(Name, 2), Len(Name), UCase(Name) FROM T'))
      .toBe(`SELECT (CASE WHEN [Qty] > 10 THEN 'Many' ELSE 'Few' END), IFNULL([Price], 0), substr([Name], 1, 3), substr([Name], 2), length([Name]), upper([Name]) FROM [T]`);
    expect(sql('SELECT Year(D), DateAdd("m", 1, D), DateDiff("d", A, B) FROM T')).toContain(`CAST(strftime('%Y', [D]) AS INTEGER)`);
    expect(sql('SELECT * FROM T WHERE D > Date() - 7')).toBe(`SELECT * FROM [T] WHERE [D] > date('now', 'localtime') - 7`);
    expect(sql('SELECT Count(*), Sum(Amount), First(Name) FROM T')).toBe(`SELECT Count(*), Sum([Amount]), min([Name]) FROM [T]`);
    expect(() => sql('SELECT Left(Name) FROM T')).toThrow(/Wrong number of arguments/);
  });

  it('translates TOP, joins, subqueries and unions', () => {
    expect(sql('SELECT TOP 5 Name FROM T ORDER BY Amount DESC')).toBe(`SELECT [Name] FROM [T] ORDER BY [Amount] COLLATE NOCASE DESC LIMIT 5`);
    expect(sql('SELECT TOP 10 PERCENT Name FROM T ORDER BY Amount')).toBe(`SELECT [Name] FROM [T] ORDER BY [Amount] COLLATE NOCASE LIMIT (SELECT CAST((COUNT(*) * 10 + 99) / 100 AS INTEGER) FROM (SELECT [Name] FROM [T]))`);
    expect(sql('SELECT C.Name, O.Amount FROM (Customers AS C INNER JOIN Orders AS O ON C.ID = O.CustomerID) LEFT JOIN Notes ON Notes.OrderID = O.ID'))
      .toBe(`SELECT [C].[Name], [O].[Amount] FROM ([Customers] AS [C] INNER JOIN [Orders] AS [O] ON [C].[ID] = [O].[CustomerID]) LEFT JOIN [Notes] ON [Notes].[OrderID] = [O].[ID]`);
    expect(sql('SELECT Name FROM T WHERE ID IN (SELECT TOP 1 ID FROM T ORDER BY ID)')).toBe(`SELECT [Name] FROM [T] WHERE [ID] IN (SELECT [ID] FROM [T] ORDER BY [ID] COLLATE NOCASE LIMIT 1)`);
    expect(sql('(SELECT A FROM X) UNION ALL (SELECT B FROM Y) ORDER BY 1')).toBe(`SELECT [A] FROM [X] UNION ALL SELECT [B] FROM [Y] ORDER BY 1`);
  });

  it('translates action queries', () => {
    expect(translate('SELECT Name, City INTO Archive FROM Customers WHERE Active = False')).toEqual({ kind: 'maketable', target: 'Archive', sql: `SELECT [Name], [City] FROM [Customers] WHERE [Active] = 0` });
    expect(translate('INSERT INTO Archive (Name, City) SELECT Name, City FROM Customers')).toEqual({ kind: 'append', target: 'Archive', sql: `INSERT INTO [Archive] ([Name], [City]) SELECT [Name], [City] FROM [Customers]` });
    expect(sql('UPDATE Products SET Products.Price = Price * 1.1 WHERE Category = "Tea"')).toBe(`UPDATE [Products] SET [Price] = [Price] * 1.1 WHERE [Category] = 'Tea' COLLATE NOCASE`);
    expect(sql('UPDATE Products INNER JOIN Suppliers ON Products.SupplierID = Suppliers.ID SET Products.Price = Products.Price * 2 WHERE Suppliers.Country = "CH"'))
      .toBe(`UPDATE [Products] AS [vdb_target] SET [Price] = [Products].[Price] * 2 FROM [Products] INNER JOIN [Suppliers] ON [Products].[SupplierID] = [Suppliers].[ID] WHERE [Products].rowid = [vdb_target].rowid AND ([Suppliers].[Country] = 'CH' COLLATE NOCASE)`);
    expect(sql('DELETE * FROM Orders WHERE Amount < 0')).toBe(`DELETE FROM [Orders] WHERE [Amount] < 0`);
    expect(sql('DELETE Orders.* FROM Orders INNER JOIN Customers ON Orders.CustomerID = Customers.ID WHERE Customers.City = "X"'))
      .toBe(`DELETE FROM [Orders] WHERE rowid IN (SELECT [Orders].rowid FROM [Orders] INNER JOIN [Customers] ON [Orders].[CustomerID] = [Customers].[ID] WHERE [Customers].[City] = 'X' COLLATE NOCASE)`);
  });

  it('makes parameters, PARAMETERS clauses and saved queries work', () => {
    expect(sql('SELECT * FROM T WHERE City = [Enter City] OR Town = [enter city]', ['Enter City'])).toBe(`SELECT * FROM [T] WHERE [City] = ?1 OR [Town] = ?1`);
    expect(sql('SELECT * FROM T WHERE Name Like [Start] & "*"', ['Start'])).toBe(`SELECT * FROM [T] WHERE [Name] LIKE replace(replace(?1 || '*', '*', '%'), '?', '_')`);
    expect(translate('PARAMETERS [From] DateTime, [To] DateTime; SELECT * FROM T WHERE D BETWEEN [From] AND [To]', { params: ['From', 'To'] }))
      .toEqual({ kind: 'select', declared: ['From', 'To'], sql: `SELECT * FROM [T] WHERE [D] BETWEEN ?1 AND ?2` });
    const saved: Record<string, string> = { bigorders: 'SELECT * FROM Orders WHERE Amount > 100', bigtea: 'SELECT * FROM BigOrders WHERE Item = "Tea"' };
    expect(translate('SELECT Count(*) FROM BigTea', { query: n => saved[n.toLowerCase()] }).sql)
      .toBe(`WITH [BigOrders] AS (SELECT * FROM [Orders] WHERE [Amount] > 100), [BigTea] AS (SELECT * FROM [BigOrders] WHERE [Item] = 'Tea' COLLATE NOCASE) SELECT Count(*) FROM [BigTea]`);
    expect(() => translate('SELECT * FROM Loop', { query: () => 'SELECT * FROM Loop' })).toThrow(/reads from itself/);
  });

  it('plans crosstabs', () => {
    const r = translate('TRANSFORM Sum(Amount) AS Total SELECT Customer FROM Orders GROUP BY Customer PIVOT Region');
    expect(r.kind).toBe('crosstab');
    expect(r.crosstab!.valuesSql).toBe(`SELECT DISTINCT [Region] FROM [Orders] ORDER BY 1`);
    expect(r.crosstab!.build(["'East'", 'NULL'])).toBe(`SELECT [Customer], Sum(CASE WHEN ([Region]) = 'East' THEN [Amount] END) AS [East], Sum(CASE WHEN ([Region]) IS NULL THEN [Amount] END) AS [<>] FROM [Orders] GROUP BY [Customer] COLLATE NOCASE`);
  });

  it('reads the crosstab the Query Design view writes', () => {
    const r = translate(['TRANSFORM Sum(Orders.Total) AS SumOfTotal', 'SELECT Customers.Name',
      'FROM Customers INNER JOIN Orders ON Customers.ID = Orders.CustomerID', 'WHERE Customers.City = "Berlin"',
      'GROUP BY Customers.Name', 'ORDER BY Customers.Name', 'PIVOT Format([Order Date], "yyyy");'].join('\n'));
    expect(r.crosstab!.valuesSql).toBe(`SELECT DISTINCT strftime('%Y', [Order Date]) FROM [Customers] INNER JOIN [Orders] ON [Customers].[ID] = [Orders].[CustomerID] WHERE [Customers].[City] = 'Berlin' COLLATE NOCASE ORDER BY 1`);
    expect(r.crosstab!.build(["'2026'"])).toBe(`SELECT [Customers].[Name], Sum(CASE WHEN (strftime('%Y', [Order Date])) = '2026' THEN [Orders].[Total] END) AS [2026] FROM [Customers] INNER JOIN [Orders] ON [Customers].[ID] = [Orders].[CustomerID] WHERE [Customers].[City] = 'Berlin' COLLATE NOCASE GROUP BY [Customers].[Name] COLLATE NOCASE ORDER BY [Customers].[Name] COLLATE NOCASE`);
  });

  it('knows query types and renames tables in stored SQL', () => {
    expect(queryTypeOf('SELECT a INTO b FROM c')).toBe('maketable');
    expect(queryTypeOf('SELECT a FROM b UNION SELECT c FROM d')).toBe('union');
    expect(queryTypeOf('PARAMETERS x Text; DELETE * FROM t')).toBe('delete');
    expect(renameInJet('SELECT Customers.Name FROM Customers INNER JOIN Orders ON Customers.ID = Orders.CustID WHERE Name = "Customers"', 'Customers', 'Clients'))
      .toBe('SELECT Clients.Name FROM Clients INNER JOIN Orders ON Clients.ID = Orders.CustID WHERE Name = "Customers"');
  });

  it('compares text without regard to case', () => {
    expect(sql("SELECT * FROM T WHERE Country = 'usa' AND N = 5 AND 'x' <> Code")).toBe(
      `SELECT * FROM [T] WHERE [Country] = 'usa' COLLATE NOCASE AND [N] = 5 AND 'x' COLLATE NOCASE <> [Code]`);
    expect(sql("SELECT * FROM T WHERE A >= 'b' AND B BETWEEN 'a' AND 'f' AND C BETWEEN 1 AND 9 AND D IN ('x', 'y') AND E NOT IN ('z') AND F IN (1, 2)")).toBe(
      `SELECT * FROM [T] WHERE [A] >= 'b' COLLATE NOCASE AND [B] BETWEEN 'a' COLLATE NOCASE AND 'f' COLLATE NOCASE AND [C] BETWEEN 1 AND 9 AND [D] COLLATE NOCASE IN ('x', 'y') AND [E] COLLATE NOCASE NOT IN ('z') AND [F] IN (1, 2)`);
    expect(sql('SELECT Country, Count(*) FROM T GROUP BY Country ORDER BY Country DESC, 2, T.Name ASC')).toBe(
      `SELECT [Country], Count(*) FROM [T] GROUP BY [Country] COLLATE NOCASE ORDER BY [Country] COLLATE NOCASE DESC, 2, [T].[Name] COLLATE NOCASE ASC`);
    // plain assignments and values stay as they are
    expect(sql("UPDATE T SET Country = 'usa'")).toBe(`UPDATE [T] SET [Country] = 'usa'`);
  });

  it('tells where select-list columns come from', () => {
    const i = selectInfo('SELECT P.UnitPrice, [Order Details].Quantity AS Qty, CCur(Sum(X.Total)) AS T, Sum(Price), A * 2 AS Twice, C.* FROM Products AS P, [Order Details] WHERE 1 = 1')!;
    expect(i.tables).toEqual([{ table: 'Products', alias: 'P' }, { table: 'Order Details', alias: 'Order Details' }]);
    expect(i.columns).toEqual([
      { table: 'P', field: 'UnitPrice' }, { table: 'Order Details', field: 'Quantity', alias: 'Qty' },
      { currency: true, table: 'X', field: 'Total', alias: 'T' }, { field: 'Price' }, { alias: 'Twice' }, { table: 'C', star: true },
    ]);
    expect(selectInfo('TRANSFORM CCur(Sum(A)) SELECT B FROM T GROUP BY B PIVOT C')!.value).toEqual({ currency: true, field: 'A' });
    expect(selectInfo('DELETE FROM T')).toBeNull();
  });
});
