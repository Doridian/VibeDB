// The sample database's forms, built in code until Form Design can make them: Customers (a columnar form with a module),
// Products (a continuous form with totals in its footer) and Orders with its Order Details subform (linked on OrderID,
// combo boxes with hidden bound columns, calculated line and order totals).

import type { VdbFile } from '../db/vdbFile';
import { newForm, section, serializeForm, type FormControl, type FormDef, type FormPropValue, type SectionKind } from '../forms/formModel';

type Props = Record<string, FormPropValue>;

class FormBuilder {
  readonly f: FormDef = newForm();
  private n = 0;
  constructor(props: Partial<FormDef['props']>) { Object.assign(this.f.props, props); }

  section(kind: SectionKind, height: number): this {
    const s = section(this.f, kind);
    s.enabled = true;
    s.height = height;
    if (kind === 'formHeader') section(this.f, 'formFooter').enabled = true;
    if (kind === 'formFooter') section(this.f, 'formHeader').enabled = true;
    return this;
  }

  add(type: FormControl['type'], name: string, sec: SectionKind, left: number, top: number, width: number, height: number, props: Props = {}, parentId: string | null = null): FormControl {
    const c: FormControl = { id: `c${++this.n}`, name, type, section: sec, parentId, left, top, width, height, props };
    this.f.controls.push(c);
    return c;
  }

  /** A label and a text box bound to `field`, one row of a columnar form. */
  field(field: string, caption: string, top: number, o: { width?: number; props?: Props; type?: FormControl['type'] } = {}): FormControl {
    this.add('Label', `${field}_Label`, 'detail', 120, top, 1500, 255, { Caption: caption });
    return this.add(o.type ?? 'TextBox', field, 'detail', 1700, top, o.width ?? 2880, 255, { ControlSource: field, ...o.props });
  }

  code(src: string): this { this.f.code = src; this.f.props.HasModule = true; return this; }
}

const TITLE_FONT = { name: 'MS Sans Serif', size: 14, bold: true, italic: false, underline: false };
const BOLD = { name: 'MS Sans Serif', size: 8, bold: true, italic: false, underline: false };

function customersForm(): FormDef {
  const b = new FormBuilder({ Caption: 'Customers', RecordSource: 'Customers', Width: 6600, OrderBy: 'CompanyName', OrderByOn: true });
  b.section('formHeader', 600).section('detail', 3500);
  section(b.f, 'formFooter').height = 0;
  b.add('Label', 'Title', 'formHeader', 120, 120, 4000, 400, { Caption: 'Customers', Font: TITLE_FONT });
  const rows: [string, string][] = [
    ['CustomerID', 'Customer ID:'], ['CompanyName', 'Company Name:'], ['ContactName', 'Contact Name:'], ['ContactTitle', 'Contact Title:'],
    ['Address', 'Address:'], ['City', 'City:'], ['Region', 'Region:'], ['PostalCode', 'Postal Code:'], ['Country', 'Country:'], ['Phone', 'Phone:'],
  ];
  rows.forEach(([f, c], i) => b.field(f, c, 120 + i * 315, { width: f === 'CustomerID' ? 900 : 3000 }));
  b.add('CommandButton', 'cmdOrders', 'detail', 4900, 120, 1500, 360, { Caption: '&Orders...' });
  b.add('CommandButton', 'cmdFind', 'detail', 4900, 540, 1500, 360, { Caption: '&Find...' });
  b.add('Label', 'lblCount', 'detail', 4900, 1000, 1600, 500, { Caption: '' });
  return b.code(`Option Compare Database
Option Explicit

Private Sub Form_Current()
    If Me.NewRecord Then
        Me.Caption = "Customers - (new)"
    Else
        Me.Caption = "Customers - " & Me!CompanyName
    End If
    lblCount.Caption = ""
End Sub

Private Sub cmdOrders_Click()
    If Me.NewRecord Then Exit Sub
    lblCount.Caption = Me!CompanyName & " has placed " & DCount("*", "Orders", "CustomerID = '" & Me!CustomerID & "'") & " orders."
    DoCmd.OpenForm "Orders", , , "CustomerID = '" & Me!CustomerID & "'"
End Sub

Private Sub cmdFind_Click()
    Dim s As String, rs As Object
    s = InputBox("Find a company whose name starts with:", "Find Customer")
    If s = "" Then Exit Sub
    Set rs = Me.RecordsetClone
    rs.FindFirst "CompanyName Like '" & s & "*'"
    If rs.NoMatch Then
        MsgBox "No company starts with '" & s & "'.", vbInformation
    Else
        Me.Bookmark = rs.Bookmark
    End If
End Sub

Private Sub CustomerID_BeforeUpdate(Cancel As Integer)
    If Len(Nz(Me!CustomerID, "")) <> 5 Then
        MsgBox "A customer ID has five letters.", vbExclamation
        Cancel = True
    End If
End Sub
`).f;
}

function productsForm(): FormDef {
  const b = new FormBuilder({
    Caption: 'Products', RecordSource: 'Products', DefaultView: 'continuous', Width: 7400, OrderBy: 'ProductName', OrderByOn: true,
  });
  b.section('formHeader', 400).section('detail', 300).section('formFooter', 420);
  const heads: [string, number, number][] = [['Product Name', 60, 3000], ['Unit Price', 3120, 1100], ['In Stock', 4280, 900], ['Reorder', 5240, 800], ['Disc.', 6120, 600]];
  heads.forEach(([c, l, w], i) => b.add('Label', `Head${i}`, 'formHeader', l, 120, w, 255, { Caption: c, Font: BOLD }));
  b.add('TextBox', 'ProductName', 'detail', 60, 20, 3000, 255, { ControlSource: 'ProductName' });
  b.add('TextBox', 'UnitPrice', 'detail', 3120, 20, 1100, 255, { ControlSource: 'UnitPrice', TextAlign: 'right' });
  b.add('TextBox', 'UnitsInStock', 'detail', 4280, 20, 900, 255, { ControlSource: 'UnitsInStock', TextAlign: 'right' });
  b.add('TextBox', 'ReorderLevel', 'detail', 5240, 20, 800, 255, { ControlSource: 'ReorderLevel', TextAlign: 'right' });
  b.add('CheckBox', 'Discontinued', 'detail', 6300, 30, 260, 240, { ControlSource: 'Discontinued' });
  b.add('Label', 'CountLabel', 'formFooter', 60, 90, 900, 255, { Caption: 'Products:' });
  b.add('TextBox', 'ProductCount', 'formFooter', 980, 90, 700, 255, { ControlSource: '=Count([ProductID])', TextAlign: 'right' });
  b.add('Label', 'ValueLabel', 'formFooter', 2000, 90, 1100, 255, { Caption: 'Stock value:' });
  b.add('TextBox', 'StockValue', 'formFooter', 3120, 90, 1500, 255, { ControlSource: '=Sum([UnitsInStock]*[UnitPrice])', Format: 'Currency', TextAlign: 'right' });
  return b.f;
}

function orderDetailsForm(): FormDef {
  const b = new FormBuilder({
    Caption: 'Order Details Subform', RecordSource: 'Order Details', DefaultView: 'continuous', Width: 7000, NavigationButtons: false,
  });
  b.section('formHeader', 300).section('detail', 290).section('formFooter', 360);
  const heads: [string, number, number][] = [['Product', 60, 2900], ['Unit Price', 3000, 1000], ['Qty', 4040, 600], ['Discount', 4680, 800], ['Line Total', 5520, 1300]];
  heads.forEach(([c, l, w], i) => b.add('Label', `Head${i}`, 'formHeader', l, 40, w, 255, { Caption: c, Font: BOLD }));
  b.add('ComboBox', 'ProductID', 'detail', 60, 15, 2900, 255, {
    ControlSource: 'ProductID', RowSource: 'SELECT ProductID, ProductName, UnitPrice FROM Products ORDER BY ProductName',
    ColumnCount: 3, ColumnWidths: '0;2880;0', BoundColumn: 1, LimitToList: true,
  });
  b.add('TextBox', 'UnitPrice', 'detail', 3000, 15, 1000, 255, { ControlSource: 'UnitPrice', TextAlign: 'right' });
  b.add('TextBox', 'Quantity', 'detail', 4040, 15, 600, 255, { ControlSource: 'Quantity', TextAlign: 'right' });
  b.add('TextBox', 'Discount', 'detail', 4680, 15, 800, 255, { ControlSource: 'Discount', TextAlign: 'right' });
  b.add('TextBox', 'LineTotal', 'detail', 5520, 15, 1300, 255, { ControlSource: '=[Quantity]*[UnitPrice]*(1-[Discount])', Format: 'Currency', TextAlign: 'right', TabStop: false });
  b.add('Label', 'TotalLabel', 'formFooter', 4040, 60, 1440, 255, { Caption: 'Order Total:', Font: BOLD });
  b.add('TextBox', 'OrderTotal', 'formFooter', 5520, 60, 1300, 255, { ControlSource: '=Sum([Quantity]*[UnitPrice]*(1-[Discount]))', Format: 'Currency', TextAlign: 'right' });
  return b.code(`Option Compare Database
Option Explicit

Private Sub ProductID_AfterUpdate()
    ' the product's list price is the line's starting price (column 2 of the combo, hidden)
    Me!UnitPrice = Me!ProductID.Column(2)
End Sub
`).f;
}

function ordersForm(): FormDef {
  const b = new FormBuilder({ Caption: 'Orders', RecordSource: 'Orders', Width: 7600, OrderBy: 'OrderID DESC', OrderByOn: true });
  b.section('formHeader', 520).section('detail', 4900);
  section(b.f, 'formFooter').height = 0;
  b.add('Label', 'Title', 'formHeader', 120, 80, 3000, 400, { Caption: 'Orders', Font: TITLE_FONT });
  b.field('OrderID', 'Order ID:', 120, { width: 900 });
  b.field('CustomerID', 'Customer:', 435, {
    type: 'ComboBox', width: 2700,
    props: { RowSource: 'SELECT CustomerID, CompanyName FROM Customers ORDER BY CompanyName', ColumnCount: 2, ColumnWidths: '0;2880', BoundColumn: 1, LimitToList: true },
  });
  b.field('EmployeeID', 'Salesperson:', 750, {
    type: 'ComboBox', width: 2400,
    props: { RowSource: 'SELECT EmployeeID, LastName & ", " & FirstName FROM Employees ORDER BY LastName', ColumnCount: 2, ColumnWidths: '0;2000', BoundColumn: 1 },
  });
  b.add('Label', 'OrderDate_Label', 'detail', 4500, 120, 1200, 255, { Caption: 'Order Date:' });
  b.add('TextBox', 'OrderDate', 'detail', 5750, 120, 1200, 255, { ControlSource: 'OrderDate' });
  b.add('Label', 'RequiredDate_Label', 'detail', 4500, 435, 1200, 255, { Caption: 'Required:' });
  b.add('TextBox', 'RequiredDate', 'detail', 5750, 435, 1200, 255, { ControlSource: 'RequiredDate' });
  b.add('Label', 'ShippedDate_Label', 'detail', 4500, 750, 1200, 255, { Caption: 'Shipped:' });
  b.add('TextBox', 'ShippedDate', 'detail', 5750, 750, 1200, 255, { ControlSource: 'ShippedDate' });
  b.add('Label', 'Freight_Label', 'detail', 4500, 1065, 1200, 255, { Caption: 'Freight:' });
  b.add('TextBox', 'Freight', 'detail', 5750, 1065, 1200, 255, { ControlSource: 'Freight', TextAlign: 'right' });
  b.add('Label', 'Status_Label', 'detail', 120, 1065, 1500, 255, { Caption: 'Status:' });
  b.add('TextBox', 'Status', 'detail', 1700, 1065, 2400, 255, { ControlSource: '=IIf(IsNull([ShippedDate]),"Not shipped yet","Shipped " & Format([ShippedDate],"mmm d, yyyy"))' });
  b.add('Subform', 'Order Details Subform', 'detail', 120, 1500, 7300, 3000, {
    SourceObject: 'Form.Order Details Subform', LinkMasterFields: 'OrderID', LinkChildFields: 'OrderID',
  });
  b.add('CommandButton', 'cmdShip', 'detail', 120, 4560, 1800, 330, { Caption: 'Mark as &Shipped' });
  return b.code(`Option Compare Database
Option Explicit

Private Sub cmdShip_Click()
    If Not IsNull(Me!ShippedDate) Then
        MsgBox "This order was shipped on " & Format(Me!ShippedDate, "Long Date") & ".", vbInformation
        Exit Sub
    End If
    Me!ShippedDate = Date
    Me.Dirty = False
End Sub

Private Sub Form_BeforeUpdate(Cancel As Integer)
    If IsNull(Me!CustomerID) Then
        MsgBox "Choose a customer for the order.", vbExclamation
        Cancel = True
    End If
End Sub
`).f;
}

/** A switchboard: buttons that open the other forms (phase 9 will generate these). */
function mainMenuForm(): FormDef {
  const b = new FormBuilder({
    Caption: 'Vibe Traders - Main Menu', Width: 4800, RecordSelectors: false, NavigationButtons: false,
  });
  b.section('formHeader', 700).section('detail', 3000);
  section(b.f, 'formFooter').height = 0;
  b.add('Label', 'Title', 'formHeader', 240, 120, 4300, 420, { Caption: 'Vibe Traders', Font: TITLE_FONT });
  const buttons: [string, string][] = [
    ['cmdCustomers', '&Customers'], ['cmdOrders', '&Orders'], ['cmdProducts', '&Products'], ['cmdNewOrder', '&New Order'],
  ];
  buttons.forEach(([n, c], i) => b.add('CommandButton', n, 'detail', 360, 180 + i * 520, 2200, 400, { Caption: c }));
  b.add('Label', 'lblInfo', 'detail', 2800, 200, 1900, 1800, { Caption: '' });
  b.add('CommandButton', 'cmdClose', 'detail', 360, 2340, 2200, 400, { Caption: 'C&lose' });
  b.add('CommandButton', 'cmdProductList', 'detail', 2800, 2340, 1700, 400, { Caption: 'Product &List' });
  return b.code(`Option Compare Database
Option Explicit

Private Sub Form_Load()
    lblInfo.Caption = DCount("*", "Customers") & " customers" & vbCrLf & _
        DCount("*", "Orders", "ShippedDate Is Null") & " orders to ship" & vbCrLf & _
        DCount("*", "Products", "UnitsInStock <= ReorderLevel And Discontinued = False") & " products to reorder"
End Sub

Private Sub cmdCustomers_Click()
    OpenOnce "Customers"
End Sub

Private Sub cmdOrders_Click()
    OpenOnce "Orders"
End Sub

Private Sub cmdProducts_Click()
    OpenOnce "Products"
End Sub

Private Sub cmdNewOrder_Click()
    DoCmd.OpenForm "Orders", , , , acFormAdd
End Sub

Private Sub cmdProductList_Click()
    DoCmd.OpenReport "Product List", acViewPreview
End Sub

Private Sub cmdClose_Click()
    DoCmd.Close
End Sub
`).f;
}

export const VIBE_TRADERS_FORMS: [string, () => FormDef][] = [
  ['Main Menu', mainMenuForm],
  ['Customers', customersForm],
  ['Products', productsForm],
  ['Order Details Subform', orderDetailsForm],
  ['Orders', ordersForm],
];

export async function createVibeTradersForms(vdb: VdbFile): Promise<void> {
  for (const [name, make] of VIBE_TRADERS_FORMS) await vdb.saveObject('form', name, serializeForm(make()));
}
