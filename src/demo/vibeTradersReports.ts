// The sample database's reports: Product List (grouped by category, made by the same code as the Report Wizard), Sales by
// Customer (orders per customer with group totals, percent of total and a grand total) and Invoice (one order per page:
// ship-to block, lines, subtotal, freight and total, "Page x of y").

import type { VdbFile } from '../db/vdbFile';
import type { FormControlType, FormPropValue } from '../forms/formModel';
import { buildReport } from '../reports/build';
import {
  defaultGroup, groupFooterId, groupHeaderId, newReport, printableWidth, reportSection, serializeReport, syncGroupSections,
  type ReportDef,
} from '../reports/reportModel';

const font = (size: number, bold = false, italic = false) => ({ name: 'Arial', size, bold, italic, underline: false });

function productList(): ReportDef {
  const def = buildReport({
    title: 'Product List', recordSource: 'Product List', style: 'corporate', layout: 'stepped',
    groups: [{ field: { name: 'CategoryName', caption: 'Category', type: 'text', size: 30 } }],
    fields: [
      { name: 'ProductName', caption: 'Product Name', type: 'text', size: 50 },
      { name: 'Supplier', type: 'text', size: 40 },
      { name: 'UnitPrice', caption: 'Unit Price', type: 'currency', format: 'Currency' },
      { name: 'UnitsInStock', caption: 'In Stock', type: 'number' },
    ],
    sorts: [{ field: 'ProductName' }],
  });
  def.groups[0].keepTogether = 'whole';
  def.props.HasModule = true;
  def.props.events = { OnNoData: '[Event Procedure]' };
  def.sections.find(s => s.id === 'detail')!.events = { OnFormat: '[Event Procedure]' };
  def.code = PRODUCT_LIST_CODE;
  return def;
}

/** Product List's module: products running low print in red and bold; an empty list says so instead of printing. */
const PRODUCT_LIST_CODE = `Option Compare Database
Option Explicit

Private Sub Report_NoData(Cancel As Integer)
    MsgBox "There are no products to list.", vbInformation, "Product List"
    Cancel = True
End Sub

Private Sub Detail_Format(Cancel As Integer, FormatCount As Integer)
    ' products running low (10 or fewer in stock) stand out
    Dim low As Boolean
    low = Nz(Me!UnitsInStock, 0) <= 10
    Me!UnitsInStock.ForeColor = IIf(low, vbRed, vbBlack)
    Me!UnitsInStock.FontBold = low
    Me!ProductName.ForeColor = IIf(low, vbRed, vbBlack)
End Sub
`;

const SALES_SQL = `SELECT Customers.CompanyName, Orders.OrderID, Orders.OrderDate, CCur(Sum([Order Details Extended].ExtendedPrice)) AS OrderTotal
FROM (Customers INNER JOIN Orders ON Customers.CustomerID = Orders.CustomerID) INNER JOIN [Order Details Extended] ON Orders.OrderID = [Order Details Extended].OrderID
GROUP BY Customers.CompanyName, Orders.OrderID, Orders.OrderDate`;

function salesByCustomer(): ReportDef {
  return buildReport({
    title: 'Sales by Customer', recordSource: SALES_SQL, style: 'plain', layout: 'outline',
    groups: [{ field: { name: 'CompanyName', caption: 'Customer', type: 'text', size: 50 } }],
    fields: [
      { name: 'OrderID', caption: 'Order ID', type: 'number' },
      { name: 'OrderDate', caption: 'Order Date', type: 'datetime', format: 'Medium Date' },
      { name: 'OrderTotal', caption: 'Order Total', type: 'currency', format: 'Currency' },
    ],
    sorts: [{ field: 'OrderDate' }],
    summary: [{ field: 'OrderTotal', fns: ['sum'] }],
    percent: true,
  });
}

function invoice(): ReportDef {
  const def = newReport();
  def.props.Caption = 'Invoice';
  def.props.RecordSource = 'Invoices';
  const W = printableWidth(def.props.page);
  def.props.Width = W;
  def.groups = [{ ...defaultGroup('OrderID'), groupHeader: true, groupFooter: true, keepTogether: 'no' }];
  syncGroupSections(def);
  let n = 0;
  const add = (type: FormControlType, name: string, section: string, left: number, top: number, width: number, height: number, props: Record<string, FormPropValue> = {}) =>
    def.controls.push({ id: `i${++n}`, name, type, section, parentId: null, left, top, width, height, props });
  const gh = groupHeaderId(0), gf = groupFooterId(0);
  reportSection(def, 'reportHeader')!.enabled = false;
  reportSection(def, 'reportFooter')!.enabled = false;
  reportSection(def, 'pageHeader')!.height = 0;
  const head = reportSection(def, gh)!;
  head.forceNewPage = 'before';
  head.repeatSection = true;
  head.height = 3300;
  add('Label', 'InvoiceTitle', gh, 0, 0, 4000, 560, { Caption: 'INVOICE', Font: font(24, true), ForeColor: 0x663300 });
  add('Label', 'Company', gh, W - 4200, 0, 4200, 300, { Caption: 'Vibe Traders Ltd.', Font: font(12, true), TextAlign: 'right' });
  add('Label', 'CompanyAddress', gh, W - 4200, 300, 4200, 260, { Caption: '12 Harbour Lane, Port Vibe', Font: font(9), TextAlign: 'right' });
  add('Rectangle', 'TitleRule', gh, 0, 640, W, 40, { BackStyle: 'normal', BackColor: 0x663300, BorderStyle: 'transparent' });
  add('Label', 'ShipToLabel', gh, 0, 800, 1500, 255, { Caption: 'Ship To:', Font: font(9, true) });
  add('TextBox', 'ShipName', gh, 0, 1060, 4300, 255, { ControlSource: 'ShipName', Font: font(10, true) });
  add('TextBox', 'ShipAddress', gh, 0, 1320, 4300, 255, { ControlSource: 'ShipAddress', Font: font(10) });
  add('TextBox', 'ShipCityCountry', gh, 0, 1580, 4300, 255, { ControlSource: '=[ShipCity] & ", " & [ShipCountry]', Font: font(10) });
  const facts: [string, string, string][] = [
    ['Order ID:', 'OrderID', ''], ['Customer:', 'Customer', ''], ['Order Date:', 'OrderDate', 'Medium Date'],
    ['Required Date:', 'RequiredDate', 'Medium Date'], ['Shipped Date:', 'ShippedDate', 'Medium Date'], ['Ship Via:', 'Shipper', ''],
  ];
  facts.forEach(([cap, field, fmt], i) => {
    add('Label', `${field}_Label`, gh, W - 4600, 800 + i * 260, 1500, 255, { Caption: cap, Font: font(9, true) });
    add('TextBox', field, gh, W - 3050, 800 + i * 260, 3050, 255, { ControlSource: field, Font: font(9), TextAlign: 'left', ...(fmt ? { Format: fmt } : {}) });
  });
  const cols: [string, string, number, number, string][] = [
    ['ProductID', 'Product ID', 0, 1000, ''], ['ProductName', 'Product', 1000, 3700, ''], ['UnitPrice', 'Unit Price', 4700, 1200, 'Currency'],
    ['Quantity', 'Quantity', 5900, 1000, ''], ['Discount', 'Discount', 6900, 1000, 'Percent'], ['ExtendedPrice', 'Extended Price', W - 1460, 1460, 'Currency'],
  ];
  add('Rectangle', 'CaptionBand', gh, 0, 2860, W, 330, { BackStyle: 'normal', BackColor: 0x663300, BorderStyle: 'transparent' });
  for (const [field, cap, x, w] of cols) {
    add('Label', `${field}_Caption`, gh, x, 2900, w, 255, { Caption: cap, Font: font(9, true), ForeColor: 0xffffff, TextAlign: field === 'ProductID' || field === 'ProductName' ? 'left' : 'right' });
  }
  const det = reportSection(def, 'detail')!;
  det.height = 300;
  for (const [field, , x, w, fmt] of cols) {
    add('TextBox', `${field}_Value`, 'detail', x, 30, w, 255, { ControlSource: field, Font: font(9), ...(fmt ? { Format: fmt } : {}), ...(field === 'ProductID' ? { TextAlign: 'left' } : {}) });
  }
  const foot = reportSection(def, gf)!;
  foot.height = 1300;
  add('Line', 'FooterRule', gf, W - 4000, 60, 4000, 0, { BorderWidth: 1 });
  const totals: [string, string, string, boolean][] = [
    ['Subtotal:', 'Subtotal', '=Sum([ExtendedPrice])', false],
    ['Freight:', 'FreightAmount', '=[Freight]', false],
    ['Total:', 'Total', '=[Subtotal] + [FreightAmount]', true],
  ];
  totals.forEach(([cap, name, src, bold], i) => {
    add('Label', `${name}_Label`, gf, W - 4000, 140 + i * 300, 1800, 255, { Caption: cap, Font: font(10, bold), TextAlign: 'right' });
    add('TextBox', name, gf, W - 2000, 140 + i * 300, 2000, 255, { ControlSource: src, Format: 'Currency', Font: font(10, bold) });
  });
  add('TextBox', 'LineCount', gf, 0, 140, 4000, 255, { ControlSource: '=Count(*) & IIf(Count(*) = 1, " line", " lines")', Font: font(9, false, true), TextAlign: 'left' });
  const pf = reportSection(def, 'pageFooter')!;
  pf.height = 400;
  add('Line', 'PageRule', 'pageFooter', 0, 40, W, 0, {});
  add('TextBox', 'Thanks', 'pageFooter', 0, 100, 5000, 255, { ControlSource: '="Thank you for your order! Printed " & Format(Date(), "Medium Date")', Font: font(8, false, true), TextAlign: 'left' });
  add('TextBox', 'PageNumbers', 'pageFooter', W - 3000, 100, 3000, 255, { ControlSource: '="Page " & [Page] & " of " & [Pages]', Font: font(8), TextAlign: 'right' });
  return def;
}

export async function createVibeTradersReports(vdb: VdbFile): Promise<void> {
  await vdb.saveObject('report', 'Product List', serializeReport(productList()));
  await vdb.saveObject('report', 'Sales by Customer', serializeReport(salesByCustomer()));
  await vdb.saveObject('report', 'Invoice', serializeReport(invoice()));
}
