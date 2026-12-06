// The "Vibe Traders" sample database: a small importer of snacks, teas, retro computer parts and desk gadgets. Everything in
// it (companies, people, products) is invented. It is built through the app's own stores (SchemaStore, RelationshipStore,
// QueryStore), so captions, formats, validation rules, keys and relationships are exactly what the designers would save.
// Data is deterministic: a seeded PRNG, no Math.random.

import type { VdbFile } from '../db/vdbFile';
import type { DbValue } from '../backend/vdbApi';
import { SchemaStore } from '../schema/schemaStore';
import { RelationshipStore } from '../schema/relationships';
import type { Relationship } from '../schema/relationshipTypes';
import { QueryStore } from '../query/queryStore';
import { newField, type FieldDef, type TableDef } from '../schema/types';
import { createVibeTradersForms } from './vibeTradersForms';
import { createVibeTradersReports } from './vibeTradersReports';
import { DEFAULT_STARTUP, saveStartup } from '../startup/startupOptions';

// -- random -------------------------------------------------------------------------------------------------------------

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// -- table designs ------------------------------------------------------------------------------------------------------

const text = (name: string, size: number, o: Partial<FieldDef> = {}): FieldDef => ({ ...newField(name, 'text'), size, ...o });
const key = (name: string, caption: string): FieldDef => ({ ...newField(name, 'autonumber'), caption });
const int = (name: string, o: Partial<FieldDef> = {}): FieldDef => ({ ...newField(name, 'number'), numberSize: 'integer', ...o });
const long = (name: string, o: Partial<FieldDef> = {}): FieldDef => ({ ...newField(name, 'number'), numberSize: 'long', defaultValue: undefined, ...o });
const date = (name: string, o: Partial<FieldDef> = {}): FieldDef => ({ ...newField(name, 'datetime'), format: 'Short Date', ...o });
const pk = (...fields: string[]) => ({ name: 'PrimaryKey', primary: true, fields: fields.map(name => ({ name })) });
const ix = (name: string, field = name, unique = false) => ({ name, unique, fields: [{ name: field }] });

/** A combo-box lookup: the key column (hidden) and the name column of a table, bound to the key. */
const lookup = (table: string, keyField: string, nameField: string, limit = true): NonNullable<FieldDef['lookup']> => ({
  displayControl: 'combobox', rowSourceType: 'table', rowSource: `SELECT [${keyField}], [${nameField}] FROM [${table}] ORDER BY [${nameField}]`,
  boundColumn: 1, columnCount: 2, columnHeads: false, columnWidths: '0;2880', listRows: 12, listWidth: 'auto', limitToList: limit,
});

const TABLES: TableDef[] = [
  {
    name: 'Categories', description: 'The families of goods we import.',
    fields: [
      key('CategoryID', 'Category ID'),
      text('CategoryName', 30, { required: true, caption: 'Category Name', description: 'Short name of the category' }),
      { ...newField('Description', 'memo'), allowZeroLength: true },
    ],
    indexes: [pk('CategoryID'), ix('CategoryName', 'CategoryName', true)],
  },
  {
    name: 'Suppliers', description: 'The makers and wholesalers we buy from.',
    fields: [
      key('SupplierID', 'Supplier ID'),
      text('CompanyName', 50, { required: true, caption: 'Company Name' }),
      text('ContactName', 40, { caption: 'Contact Name' }),
      text('ContactTitle', 40, { caption: 'Contact Title' }),
      text('Address', 60), text('City', 30), text('Region', 30),
      text('PostalCode', 12, { caption: 'Postal Code' }),
      text('Country', 30), text('Phone', 24),
    ],
    indexes: [pk('SupplierID'), ix('CompanyName'), ix('Country')],
  },
  {
    name: 'Products', description: 'Everything we stock.',
    fields: [
      key('ProductID', 'Product ID'),
      text('ProductName', 50, { required: true, caption: 'Product Name' }),
      long('SupplierID', { caption: 'Supplier', lookup: lookup('Suppliers', 'SupplierID', 'CompanyName') }),
      long('CategoryID', { caption: 'Category', lookup: lookup('Categories', 'CategoryID', 'CategoryName') }),
      text('QuantityPerUnit', 30, { caption: 'Quantity Per Unit', description: 'e.g. 12 tins per case' }),
      { ...newField('UnitPrice', 'currency'), caption: 'Unit Price', format: 'Currency', decimalPlaces: 2, validationRule: '>=0', validationText: 'The unit price cannot be negative.' },
      int('UnitsInStock', { caption: 'Units In Stock', validationRule: '>=0', validationText: 'Stock cannot go below zero.' }),
      int('UnitsOnOrder', { caption: 'Units On Order' }),
      int('ReorderLevel', { caption: 'Reorder Level' }),
      { ...newField('Discontinued', 'yesno'), description: 'Tick when we no longer restock this product' },
    ],
    indexes: [pk('ProductID'), ix('ProductName'), ix('SupplierID'), ix('CategoryID')],
  },
  {
    name: 'Customers', description: 'Shops, cafes and offices that buy from us.',
    fields: [
      text('CustomerID', 5, { required: true, caption: 'Customer ID', description: 'Five letters, from the company name' }),
      text('CompanyName', 50, { required: true, caption: 'Company Name' }),
      text('ContactName', 40, { caption: 'Contact Name' }),
      text('ContactTitle', 40, { caption: 'Contact Title' }),
      text('Address', 60), text('City', 30), text('Region', 30),
      text('PostalCode', 12, { caption: 'Postal Code' }),
      text('Country', 30), text('Phone', 24), text('Fax', 24),
    ],
    indexes: [pk('CustomerID'), ix('CompanyName'), ix('City'), ix('PostalCode'), ix('Country')],
  },
  {
    name: 'Employees', description: 'Our staff. ReportsTo points at the manager.',
    fields: [
      key('EmployeeID', 'Employee ID'),
      text('LastName', 30, { required: true, caption: 'Last Name' }),
      text('FirstName', 20, { required: true, caption: 'First Name' }),
      text('Title', 40), text('TitleOfCourtesy', 20, { caption: 'Title Of Courtesy' }),
      date('BirthDate', { caption: 'Birth Date' }),
      date('HireDate', { caption: 'Hire Date', validationRule: '<=Date()', validationText: 'The hire date cannot be in the future.' }),
      text('Address', 60), text('City', 30), text('Region', 30),
      text('PostalCode', 12, { caption: 'Postal Code' }), text('Country', 30),
      text('HomePhone', 24, { caption: 'Home Phone' }), text('Extension', 4),
      { ...newField('Notes', 'memo'), allowZeroLength: true },
      long('ReportsTo', { caption: 'Reports To', description: 'EmployeeID of the manager' }),
    ],
    indexes: [pk('EmployeeID'), ix('LastName'), ix('ReportsTo')],
  },
  {
    name: 'Shippers', description: 'Couriers that carry our parcels.',
    fields: [key('ShipperID', 'Shipper ID'), text('CompanyName', 40, { required: true, caption: 'Company Name' }), text('Phone', 24)],
    indexes: [pk('ShipperID')],
  },
  {
    name: 'Orders', description: 'One row per customer order.',
    validationRule: '[RequiredDate] >= [OrderDate]', validationText: 'The required date cannot be before the order date.',
    fields: [
      key('OrderID', 'Order ID'),
      text('CustomerID', 5, { required: true, caption: 'Customer', lookup: lookup('Customers', 'CustomerID', 'CompanyName') }),
      long('EmployeeID', { caption: 'Employee', lookup: { ...lookup('Employees', 'EmployeeID', 'LastName'), rowSource: 'SELECT [EmployeeID], [FirstName] & " " & [LastName] FROM [Employees] ORDER BY [LastName]' } }),
      date('OrderDate', { caption: 'Order Date', defaultValue: 'Date()' }),
      date('RequiredDate', { caption: 'Required Date' }),
      date('ShippedDate', { caption: 'Shipped Date' }),
      long('ShipVia', { caption: 'Ship Via', lookup: lookup('Shippers', 'ShipperID', 'CompanyName') }),
      { ...newField('Freight', 'currency'), format: 'Currency', decimalPlaces: 2 },
      text('ShipName', 50, { caption: 'Ship Name' }), text('ShipAddress', 60, { caption: 'Ship Address' }),
      text('ShipCity', 30, { caption: 'Ship City' }), text('ShipRegion', 30, { caption: 'Ship Region' }),
      text('ShipPostalCode', 12, { caption: 'Ship Postal Code' }), text('ShipCountry', 30, { caption: 'Ship Country' }),
    ],
    indexes: [pk('OrderID'), ix('CustomerID'), ix('EmployeeID'), ix('OrderDate'), ix('ShippedDate'), ix('ShipVia')],
  },
  {
    name: 'Order Details', description: 'The lines of each order: product, price, quantity and discount.',
    fields: [
      long('OrderID', { caption: 'Order ID', required: true }),
      long('ProductID', { caption: 'Product', required: true, lookup: lookup('Products', 'ProductID', 'ProductName') }),
      { ...newField('UnitPrice', 'currency'), caption: 'Unit Price', format: 'Currency', decimalPlaces: 2, required: true, validationRule: '>=0', validationText: 'The unit price cannot be negative.' },
      int('Quantity', { required: true, defaultValue: '1', validationRule: '>0', validationText: 'Order at least one.' }),
      { ...newField('Discount', 'number'), numberSize: 'single', format: 'Percent', required: true, defaultValue: '0', validationRule: '>=0 And <=1', validationText: 'The discount is a fraction between 0 and 1 (0.1 = 10%).' },
    ],
    indexes: [pk('OrderID', 'ProductID'), ix('OrderID'), ix('ProductID')],
  },
];

const REL = (table: string, foreignTable: string, field: string, foreignField = field, o: Partial<Relationship> = {}): Relationship => ({
  name: `${table}${foreignTable}`.replace(/ /g, ''), table, foreignTable, fields: [{ field, foreignField }],
  enforce: true, cascadeUpdate: true, cascadeDelete: false, joinType: 1, ...o,
});

const RELATIONSHIPS: Relationship[] = [
  REL('Categories', 'Products', 'CategoryID'),
  REL('Suppliers', 'Products', 'SupplierID'),
  REL('Customers', 'Orders', 'CustomerID'),
  REL('Employees', 'Orders', 'EmployeeID'),
  REL('Shippers', 'Orders', 'ShipperID', 'ShipVia'),
  REL('Orders', 'Order Details', 'OrderID', 'OrderID', { cascadeDelete: true }),
  REL('Products', 'Order Details', 'ProductID'),
  REL('Employees', 'Employees', 'EmployeeID', 'ReportsTo', { name: 'EmployeesManager' }),
];

// -- the data -----------------------------------------------------------------------------------------------------------

const CATEGORIES: [string, string][] = [
  ['Teas & Coffees', 'Loose leaf, bagged and roasted, for desks and kitchens'],
  ['Savory Snacks', 'Crisps, crackers, nuts and things that crunch'],
  ['Sweets', 'Chocolate, gummies, hard candy and baked treats'],
  ['Pantry', 'Sauces, spreads, grains and tinned goods'],
  ['Retro Parts', 'Chips, boards, drives and cases from the beige era'],
  ['Cables & Adapters', 'The right plug for the wrong socket'],
  ['Desk Gadgets', 'Lamps, mats, mugs and fidget hardware'],
  ['Fizzy Drinks', 'Sodas, tonics and sparkling waters'],
];

// per category: [name, quantity per unit, price]
const PRODUCTS: [string, string, number][][] = [
  [['Sunrise Assam', '20 bags per box', 6.4], ['Mossy Oolong', '250 g tin', 11.9], ['Midnight Earl Grey', '20 bags per box', 5.9], ['Cold Brew Concentrate', '12 bottles per case', 28], ['Yerba Verde', '500 g bag', 9.75], ['Jasmine Pearls', '100 g tin', 13.5], ['Dark Roast Beans', '1 kg bag', 17.2], ['Chai Dust', '10 sachets per box', 4.3], ['Hibiscus Cooler', '20 bags per box', 5.1]],
  [['Salted Seaweed Crisps', '24 bags per case', 21], ['Smoky Chickpea Puffs', '30 bags per case', 19.5], ['Cheddar Crackers', '12 boxes per case', 14.8], ['Wasabi Peas', '500 g tub', 6.2], ['Honey Roast Cashews', '250 g jar', 8.9], ['Pretzel Knots', '1 kg bag', 5.5], ['Chili Lime Corn', '24 bags per case', 18.3], ['Truffle Popcorn', '12 tins per case', 33], ['Rye Chips', '18 bags per case', 16.4]],
  [['Dark Sea Salt Squares', '24 bars per box', 27.5], ['Sour Cherry Gummies', '1 kg bag', 12.6], ['Butterscotch Discs', '500 g tin', 7.8], ['Stroopwafel Stack', '16 per box', 9.1], ['Matcha Truffles', '12 pieces per box', 15.4], ['Peanut Brittle', '400 g tin', 6.9], ['Lemon Fizz Drops', '300 g tin', 4.8], ['Almond Nougat', '200 g bar', 5.2], ['Caramel Buttons', '1 kg bag', 11.3]],
  [['Black Garlic Paste', '12 jars per case', 36], ['Smoked Paprika', '100 g tin', 4.4], ['Roasted Tomato Passata', '6 jars per case', 15.9], ['Forest Honey', '500 g jar', 10.8], ['Pearl Barley', '2 kg bag', 3.6], ['Miso Brown Paste', '1 kg tub', 12.2], ['Sunflower Tahini', '16 jars per case', 41], ['Pickled Beetroot', '12 jars per case', 20.7], ['Wild Rice Mix', '1 kg bag', 8.4]],
  [['Z80 Processor (tested)', '10 per tray', 38], ['64 KB RAM Module', '5 per tube', 22.5], ['Beige Keyboard Case', '1 unit', 45], ['Floppy Drive 3.5in', '1 unit', 64], ['Sound Chip, Square Wave', '10 per tray', 29.9], ['Green Phosphor Monitor', '1 unit', 119], ['Trackball Mouse', '1 unit', 34.5], ['ISA Video Card', '1 unit', 52], ['Power Supply 200 W', '1 unit', 41.5]],
  [['Serial Cable, 2 m', '10 per bag', 24], ['Null Modem Adapter', '20 per box', 31], ['Parallel Printer Cable', '10 per bag', 27.5], ['RCA to Scart Lead', '10 per bag', 19], ['Joystick Splitter', '5 per box', 17.5], ['PS/2 to USB Bridge', '10 per box', 26.4], ['Coax Terminator', '50 per bag', 12], ['Cartridge Contact Cleaner', '12 per case', 23.8], ['Cassette Interface Lead', '1 unit', 14.9]],
  [['Amber Desk Lamp', '1 unit', 29.5], ['Cork Coaster Set', '6 sets per box', 11], ['Mechanical Fidget Cube', '12 per case', 43], ['Pixel Mug', '6 per box', 21.5], ['Graph Paper Pad', '10 pads per pack', 15.2], ['Cable Clip Rainbow', '100 per tub', 9.9], ['Wrist Rest, Gel', '1 unit', 16.8], ['Desk Plant, Plastic', '1 unit', 7.5], ['Sticker Sheets, Vintage', '20 sheets per pack', 6.6]],
  [['Ginger Zinger', '24 cans per case', 18.9], ['Blood Orange Soda', '24 cans per case', 17.4], ['Elderflower Tonic', '12 bottles per case', 20.8], ['Cola Reserve', '24 bottles per case', 22.2], ['Sparkling Lime Water', '24 cans per case', 14.5], ['Root Beer Float Mix', '12 bottles per case', 19.6], ['Pear Spritz', '12 bottles per case', 16.9]],
];

const SUPPLIERS: [string, string, string, string, string, string, string][] = [
  // company, contact, title, city, region, country, postal
  ['Kettleworks Trading', 'Maren Holloway', 'Sales Manager', 'Bristol', 'England', 'UK', 'BS1 4DJ'],
  ['Pinecone Provisions', 'Eero Salminen', 'Export Lead', 'Tampere', '', 'Finland', '33100'],
  ['Retro Rescue GmbH', 'Dieter Brandl', 'Owner', 'Leipzig', 'Saxony', 'Germany', '04109'],
  ['Sakura Snackworks', 'Yuki Hara', 'Account Director', 'Osaka', 'Kansai', 'Japan', '530-0001'],
  ['Maple & Mortar', 'Colette Archambault', 'Purchasing Agent', 'Montreal', 'QC', 'Canada', 'H2Y 1C6'],
  ['Copperfield Cables', 'Rhys Penhaligon', 'Director', 'Cardiff', 'Wales', 'UK', 'CF10 1EP'],
  ['Silverleaf Teas', 'Anjali Rao', 'Head Blender', 'Darjeeling', 'West Bengal', 'India', '734101'],
  ['Brightside Gadgets', 'Tomas Novak', 'Sales Rep', 'Brno', '', 'Czech Republic', '602 00'],
  ['Lunar Lollies', 'Beatriz Quintana', 'Marketing Manager', 'Valencia', '', 'Spain', '46001'],
  ['Ferrous Computing Surplus', 'Walt Kowalczyk', 'Warehouse Chief', 'Cleveland', 'OH', 'USA', '44113'],
  ['Fjord & Fizz', 'Ingrid Halvorsen', 'Brand Manager', 'Bergen', '', 'Norway', '5003'],
  ['Harvest Moon Pantry', 'Dale Whitcombe', 'Owner', 'Portland', 'OR', 'USA', '97205'],
  ['Pixel Pottery Co.', 'Mei Lin Tan', 'Designer', 'Singapore', '', 'Singapore', '048623'],
  ['Old Port Roasters', 'Matteo Ferraro', 'Roastmaster', 'Trieste', 'FVG', 'Italy', '34121'],
  ['Cobalt Chip Exchange', 'Priya Nair', 'Sourcing Specialist', 'Austin', 'TX', 'USA', '78701'],
];
// which supplier mostly makes which category (index into SUPPLIERS)
const CATEGORY_SUPPLIERS: number[][] = [[0, 6, 13], [1, 3, 11], [3, 8, 4], [11, 1, 4], [2, 9, 14], [5, 9, 7], [7, 12, 5], [10, 11, 8]];

const FIRST = ['Ada', 'Bruno', 'Chiara', 'Dev', 'Elif', 'Farid', 'Greta', 'Hugo', 'Imani', 'Jonas', 'Katya', 'Liam', 'Mina', 'Nils', 'Olga', 'Pablo', 'Quinn', 'Rosa', 'Sven', 'Tilda', 'Uma', 'Viktor', 'Wren', 'Xavier', 'Yara', 'Zoe', 'Amir', 'Bea', 'Cormac', 'Dalia'];
const LAST = ['Ashdown', 'Berg', 'Castellano', 'Dumont', 'Eriksson', 'Fontaine', 'Goldberg', 'Hartmann', 'Ivanova', 'Jørgensen', 'Kowalski', 'Laurent', 'Moreau', 'Nakamura', 'Okafor', 'Petrov', 'Quist', 'Rossi', 'Santos', 'Tanaka', 'Underhill', 'Varga', 'Weber', 'Yilmaz', 'Zimmer', 'Abbott', 'Brandt', 'Costa', 'Delgado', 'Ek'];
const TITLES = ['Owner', 'Purchasing Manager', 'Buyer', 'Sales Representative', 'Marketing Assistant', 'Accounting Manager', 'Store Manager', 'Office Manager'];
const BIZ_A = ['Blue', 'Golden', 'Quiet', 'Rusty', 'Little', 'Grand', 'Happy', 'Northern', 'Corner', 'Lucky', 'Velvet', 'Sunny', 'Paper', 'Copper', 'Wild', 'Crooked', 'Tidy', 'Merry', 'Salty', 'Misty', 'Neon', 'Cosy', 'Rapid', 'Bold'];
const BIZ_B = ['Pigeon', 'Kettle', 'Lantern', 'Anchor', 'Fox', 'Teapot', 'Cabbage', 'Compass', 'Owl', 'Biscuit', 'Barrel', 'Whistle', 'Button', 'Mango', 'Pebble', 'Thistle', 'Rocket', 'Acorn', 'Hammock', 'Ferry', 'Pickle', 'Lighthouse', 'Marble', 'Walnut'];
const BIZ_C = ['Market', 'Cafe', 'Emporium', 'Deli', 'Supplies', 'Trading', 'Office', 'Corner Shop', 'Pantry', 'Workshop', 'Co-op', 'Stores'];

// city, region, country, postal pattern (# digit, @ letter), phone prefix
const PLACES: [string, string, string, string, string][] = [
  ['Seattle', 'WA', 'USA', '98101', '+1 206'], ['Chicago', 'IL', 'USA', '60601', '+1 312'], ['Denver', 'CO', 'USA', '80202', '+1 303'], ['Boston', 'MA', 'USA', '02108', '+1 617'],
  ['Toronto', 'ON', 'Canada', 'M5V 2T6', '+1 416'], ['Vancouver', 'BC', 'Canada', 'V6B 1A1', '+1 604'],
  ['Manchester', 'England', 'UK', 'M1 1AE', '+44 161'], ['Edinburgh', 'Scotland', 'UK', 'EH1 1YZ', '+44 131'], ['Leeds', 'England', 'UK', 'LS1 4AP', '+44 113'],
  ['Hamburg', '', 'Germany', '20095', '+49 40'], ['Munich', 'Bavaria', 'Germany', '80331', '+49 89'], ['Cologne', '', 'Germany', '50667', '+49 221'],
  ['Lyon', '', 'France', '69001', '+33 4'], ['Lille', '', 'France', '59000', '+33 3'],
  ['Utrecht', '', 'Netherlands', '3511 AA', '+31 30'], ['Ghent', '', 'Belgium', '9000', '+32 9'],
  ['Gothenburg', '', 'Sweden', '411 05', '+46 31'], ['Oslo', '', 'Norway', '0150', '+47 22'],
  ['Sydney', 'NSW', 'Australia', '2000', '+61 2'], ['Melbourne', 'VIC', 'Australia', '3000', '+61 3'],
  ['Kyoto', 'Kansai', 'Japan', '600-8216', '+81 75'], ['Turin', 'Piedmont', 'Italy', '10121', '+39 011'],
];

const SHIPPERS: [string, string][] = [['Swift Parcel Co.', '+1 555 0100'], ['Tortoise Freight', '+1 555 0142'], ['Overnight Owl Express', '+1 555 0177']];

const EMPLOYEES: [string, string, string, string, string, string, number | null, string][] = [
  // last, first, title, courtesy, hired, city, reportsTo, notes
  ['Thornbury', 'Marguerite', 'Chief Executive', 'Ms.', '2019-02-04', 'Seattle', null, 'Founded Vibe Traders from a garage full of tea.'],
  ['Okonkwo', 'Desmond', 'Vice President, Sales', 'Mr.', '2019-06-17', 'Tacoma', 1, 'Speaks four languages and knows every customer by name.'],
  ['Lindqvist', 'Saga', 'Sales Manager', 'Ms.', '2020-03-09', 'Seattle', 2, 'Runs the Nordic accounts.'],
  ['Alvarez', 'Rafael', 'Sales Representative', 'Mr.', '2020-09-21', 'Bellevue', 3, 'Collects vintage keyboards.'],
  ['Fitzgerald', 'Nora', 'Sales Representative', 'Ms.', '2021-01-11', 'Seattle', 3, 'Joined from a tea importer in Dublin.'],
  ['Bhatt', 'Kiran', 'Sales Representative', 'Dr.', '2021-07-05', 'Redmond', 3, 'Holds a PhD in food chemistry.'],
  ['Moreau', 'Julien', 'Inside Sales Coordinator', 'Mr.', '2022-04-18', 'Seattle', 2, 'Answers the phone before it finishes ringing.'],
  ['Kaczmarek', 'Zofia', 'Sales Representative', 'Ms.', '2023-02-27', 'Kirkland', 3, 'Never lost a shipment, so far.'],
  ['Brightwater', 'Theo', 'Sales Representative', 'Mr.', '2023-10-02', 'Seattle', 2, 'Weekend soldering enthusiast.'],
];

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const isoDate = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86400000);

interface Customer { id: string; company: string; contact: string; title: string; address: string; city: string; region: string; postal: string; country: string; phone: string; fax: string }

function makeCustomers(rnd: () => number, count: number): Customer[] {
  const pick = <T,>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)]!;
  const used = new Set<string>(), names = new Set<string>(), out: Customer[] = [];
  while (out.length < count) {
    const company = `${pick(BIZ_A)} ${pick(BIZ_B)} ${pick(BIZ_C)}`;
    if (names.has(company)) continue;
    names.add(company);
    const letters = company.replace(/[^A-Za-z ]/g, '').split(' ');
    let id = (letters[0]!.slice(0, 3) + letters[1]!.slice(0, 2)).toUpperCase();
    for (let n = 0; used.has(id); n++) id = (letters[0]!.slice(0, 3) + letters[1]!.slice(0, 1) + String.fromCharCode(65 + n)).toUpperCase();
    used.add(id);
    const [city, region, country, postal, dial] = pick(PLACES);
    const phone = (): string => `${dial} ${pad(Math.floor(rnd() * 900) + 100, 3)} ${pad(Math.floor(rnd() * 9000) + 1000, 4)}`;
    out.push({
      id, company, contact: `${pick(FIRST)} ${pick(LAST)}`, title: pick(TITLES), address: `${Math.floor(rnd() * 190) + 1} ${pick(BIZ_B)} ${pick(['Street', 'Lane', 'Road', 'Row', 'Way', 'Quay'])}`,
      city, region, postal, country, phone: phone(), fax: rnd() < 0.5 ? phone() : '',
    });
  }
  return out;
}

const nul = (s: string): DbValue => (s === '' ? null : s);

// -- queries ------------------------------------------------------------------------------------------------------------

const QUERIES: [string, string][] = [
  ['Product List', `SELECT Products.ProductID, Products.ProductName, Categories.CategoryName, Suppliers.CompanyName AS Supplier, Products.UnitPrice, Products.UnitsInStock
FROM (Products INNER JOIN Categories ON Products.CategoryID = Categories.CategoryID) INNER JOIN Suppliers ON Products.SupplierID = Suppliers.SupplierID
ORDER BY Products.ProductName;`],
  ['Current Product List', `SELECT Products.ProductID, Products.ProductName, Products.UnitPrice
FROM Products
WHERE Products.Discontinued = False
ORDER BY Products.ProductName;`],
  ['Orders Qry', `SELECT Orders.OrderID, Orders.CustomerID, Orders.EmployeeID, Orders.OrderDate, Orders.RequiredDate, Orders.ShippedDate, Customers.CompanyName, Customers.City, Customers.Country
FROM Customers INNER JOIN Orders ON Customers.CustomerID = Orders.CustomerID;`],
  ['Order Details Extended', `SELECT [Order Details].OrderID, [Order Details].ProductID, Products.ProductName, [Order Details].UnitPrice, [Order Details].Quantity, [Order Details].Discount,
CCur([Order Details].UnitPrice * [Quantity] * (1 - [Discount])) AS ExtendedPrice
FROM Products INNER JOIN [Order Details] ON Products.ProductID = [Order Details].ProductID
ORDER BY [Order Details].OrderID;`],
  ['Sales by Category', `SELECT Categories.CategoryName, CCur(Sum([Order Details Extended].ExtendedPrice)) AS CategorySales
FROM (Categories INNER JOIN Products ON Categories.CategoryID = Products.CategoryID) INNER JOIN [Order Details Extended] ON Products.ProductID = [Order Details Extended].ProductID
GROUP BY Categories.CategoryName
ORDER BY Sum([Order Details Extended].ExtendedPrice) DESC;`],
  ['Sales by Customer', `SELECT Customers.CompanyName, Count(Orders.OrderID) AS OrderCount, CCur(Sum([Order Details Extended].ExtendedPrice)) AS TotalSales
FROM (Customers INNER JOIN Orders ON Customers.CustomerID = Orders.CustomerID) INNER JOIN [Order Details Extended] ON Orders.OrderID = [Order Details Extended].OrderID
GROUP BY Customers.CompanyName
ORDER BY Sum([Order Details Extended].ExtendedPrice) DESC;`],
  ['Customers by Country', `PARAMETERS [Enter country:] Text;
SELECT Customers.CustomerID, Customers.CompanyName, Customers.ContactName, Customers.City, Customers.Country
FROM Customers
WHERE Customers.Country = [Enter country:]
ORDER BY Customers.CompanyName;`],
  ['Quarterly Orders by Product', `TRANSFORM CCur(Sum([Order Details Extended].ExtendedPrice)) AS ProductSales
SELECT Products.ProductName
FROM Products INNER JOIN ([Order Details Extended] INNER JOIN Orders ON [Order Details Extended].OrderID = Orders.OrderID) ON Products.ProductID = [Order Details Extended].ProductID
WHERE Year(Orders.OrderDate) = 2025
GROUP BY Products.ProductName
PIVOT "Qtr " & DatePart("q", Orders.OrderDate) IN ("Qtr 1", "Qtr 2", "Qtr 3", "Qtr 4");`],
  ['Ten Most Expensive Products', `SELECT TOP 10 Products.ProductName AS TenMostExpensiveProducts, Products.UnitPrice
FROM Products
ORDER BY Products.UnitPrice DESC;`],
  ['Invoices', `SELECT Orders.ShipName, Orders.ShipAddress, Orders.ShipCity, Orders.ShipCountry, Customers.CompanyName AS Customer, Orders.OrderID, Orders.OrderDate, Orders.RequiredDate, Orders.ShippedDate,
Shippers.CompanyName AS Shipper, [Order Details].ProductID, Products.ProductName, [Order Details].UnitPrice, [Order Details].Quantity, [Order Details].Discount,
CCur([Order Details].UnitPrice * [Quantity] * (1 - [Discount])) AS ExtendedPrice, Orders.Freight
FROM Shippers INNER JOIN (Products INNER JOIN ((Employees INNER JOIN (Customers INNER JOIN Orders ON Customers.CustomerID = Orders.CustomerID) ON Employees.EmployeeID = Orders.EmployeeID) INNER JOIN [Order Details] ON Orders.OrderID = [Order Details].OrderID) ON Products.ProductID = [Order Details].ProductID) ON Shippers.ShipperID = Orders.ShipVia;`],
  ['Discontinue Slow Products', `UPDATE Products SET Products.Discontinued = True
WHERE Products.UnitsInStock > 100 AND Products.UnitsOnOrder = 0 AND Products.Discontinued = False;`],
];

// -- the module ---------------------------------------------------------------------------------------------------------

const UTILITY_FUNCTIONS = `Option Compare Database
Option Explicit

' Utility procedures for the Vibe Traders sample database. Run any Sub with F5 (the cursor in it) or type its name
' in the Immediate window (Ctrl+G); functions work there too: ? OrderTotal(1)

' Prints the five customers with the highest sales.
Sub ShowTopCustomers()
    Dim rs As Object
    Dim n As Integer
    Set rs = CurrentDb.OpenRecordset("SELECT TOP 5 CompanyName, OrderCount, TotalSales FROM [Sales by Customer] ORDER BY TotalSales DESC")
    Debug.Print "Top customers by sales"
    Do Until rs.EOF
        n = n + 1
        Debug.Print n & ". " & rs!CompanyName & " - " & rs!OrderCount & " orders, " & Format(rs!TotalSales, "Currency")
        rs.MoveNext
    Loop
    rs.Close
End Sub

' Raises every unit price by pct percent (RaisePrices 5 = five percent).
Sub RaisePrices(pct As Double)
    CurrentDb.Execute "UPDATE Products SET UnitPrice = Round(UnitPrice * " & Str(1 + pct / 100) & ", 2) WHERE Discontinued = False", dbFailOnError
    Debug.Print CurrentDb.RecordsAffected & " prices raised by " & pct & "%"
End Sub

' "VT-00042" for order 42.
Function FormatOrderNumber(OrderID As Long) As String
    FormatOrderNumber = "VT-" & Format(OrderID, "00000")
End Function

' How many orders a customer has placed.
Function CountOrders(CustomerID As String) As Long
    CountOrders = DCount("*", "Orders", "CustomerID = '" & Replace(CustomerID, "'", "''") & "'")
End Function

' Total value of an order after discounts.
Function OrderTotal(OrderID As Long) As Currency
    OrderTotal = Nz(DSum("UnitPrice * Quantity * (1 - Discount)", "Order Details", "OrderID = " & OrderID), 0)
End Function

' The company name of a customer ID (Null when there is no such customer).
Function CompanyOf(CustomerID As String) As Variant
    CompanyOf = DLookup("CompanyName", "Customers", "CustomerID = '" & Replace(CustomerID, "'", "''") & "'")
End Function

' Opens a form unless it is open already (the Main Menu's buttons use it).
Sub OpenOnce(FormName As String)
    If CurrentProject.AllForms(FormName).IsLoaded Then
        Forms(FormName).SetFocus
    Else
        DoCmd.OpenForm FormName
    End If
End Sub

' A tour of the above.
Sub Main()
    Dim c As String
    ShowTopCustomers
    c = DMin("CustomerID", "Customers")
    Debug.Print FormatOrderNumber(42), CountOrders(c) & " orders for " & CompanyOf(c)
    Debug.Print "Order 1 totals " & Format(OrderTotal(1), "Currency")
    Debug.Print DCount("*", "Orders", "ShippedDate Is Null") & " orders not shipped yet, oldest from " & DMin("OrderDate", "Orders", "ShippedDate Is Null")
End Sub
`;

// -- build --------------------------------------------------------------------------------------------------------------

/** Fills an empty, freshly opened .vdb with the Vibe Traders sample database. */
export async function createVibeTraders(vdb: VdbFile): Promise<void> {
  const schema = new SchemaStore(vdb);
  const rels = new RelationshipStore(vdb, schema);
  const queries = new QueryStore(vdb, schema);
  const rnd = mulberry32(20001);
  const pick = <T,>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)]!;
  const between = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));

  for (const t of TABLES) await schema.create(t);
  for (const r of RELATIONSHIPS) await rels.save(r);
  // every list shows all its fields (header 20 px, 15 px per field, plus the "*" row)
  const box = (name: string, x: number, y: number) => {
    const fields = TABLES.find(t => t.name === name)!.fields.length;
    return { name, x, y, width: 160, height: 20 + (fields + 1) * 15 + 2 };
  };
  await rels.saveLayout({
    tables: [
      box('Categories', 20, 20), box('Suppliers', 20, 130),
      box('Products', 240, 20), box('Employees', 240, 250),
      box('Order Details', 470, 20), box('Orders', 470, 160),
      box('Customers', 700, 20), box('Shippers', 700, 270),
    ],
  });

  const customers = makeCustomers(rnd, 90);
  const productRows: { id: number; price: number; cat: number }[] = [];
  const start = new Date(Date.UTC(2024, 0, 2)), spanDays = 1054;   // up to late November 2026
  const cutoff = new Date(Date.UTC(2026, 10, 18));

  await vdb.transaction(async tx => {
    const ins = (table: string, cols: string[], vals: DbValue[]) =>
      tx.execute(`INSERT INTO ${table.includes(' ') ? `[${table}]` : table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, vals);

    for (const [name, desc] of CATEGORIES) await ins('Categories', ['CategoryName', 'Description'], [name, desc]);
    for (const [company, contact, title, city, region, country, postal] of SUPPLIERS) {
      await ins('Suppliers', ['CompanyName', 'ContactName', 'ContactTitle', 'Address', 'City', 'Region', 'PostalCode', 'Country', 'Phone'],
        [company, contact, title, `${between(1, 99)} ${pick(BIZ_B)} Street`, city, nul(region), postal, country, `+00 ${between(100, 999)} ${between(1000, 9999)}`]);
    }
    let pid = 0;
    PRODUCTS.forEach((list, ci) => {
      for (const [name, qty, price] of list) productRows.push({ id: ++pid, price, cat: ci + 1 });
    });
    pid = 0;
    for (let ci = 0; ci < PRODUCTS.length; ci++) {
      for (const [name, qty, price] of PRODUCTS[ci]!) {
        pid++;
        const supplier = CATEGORY_SUPPLIERS[ci]![(pid + ci) % 3]! + 1;
        const reorder = pick([0, 5, 10, 15, 20, 25]);
        await ins('Products', ['ProductName', 'SupplierID', 'CategoryID', 'QuantityPerUnit', 'UnitPrice', 'UnitsInStock', 'UnitsOnOrder', 'ReorderLevel', 'Discontinued'],
          [name, supplier, ci + 1, qty, price, pid % 11 === 0 ? between(101, 140) : between(0, 90), rnd() < 0.3 ? between(10, 60) : 0, reorder, pid % 23 === 0 ? 1 : 0]);
      }
    }
    for (const c of customers) {
      await ins('Customers', ['CustomerID', 'CompanyName', 'ContactName', 'ContactTitle', 'Address', 'City', 'Region', 'PostalCode', 'Country', 'Phone', 'Fax'],
        [c.id, c.company, c.contact, c.title, c.address, c.city, nul(c.region), c.postal, c.country, c.phone, nul(c.fax)]);
    }
    for (const [last, first, title, courtesy, hired, city, boss, notes] of EMPLOYEES) {
      const hire = new Date(hired + 'T00:00:00Z');
      const born = new Date(Date.UTC(1965 + between(0, 28), between(0, 11), between(1, 28)));
      await ins('Employees', ['LastName', 'FirstName', 'Title', 'TitleOfCourtesy', 'BirthDate', 'HireDate', 'Address', 'City', 'Region', 'PostalCode', 'Country', 'HomePhone', 'Extension', 'Notes', 'ReportsTo'],
        [last, first, title, courtesy, isoDate(born), isoDate(hire), `${between(1, 400)} ${pick(BIZ_B)} Avenue`, city, 'WA', `98${between(100, 199)}`, 'USA', `(206) 555-${between(1000, 9999)}`, String(between(1000, 9999)), notes, boss]);
    }
    for (const [name, phone] of SHIPPERS) await ins('Shippers', ['CompanyName', 'Phone'], [name, phone]);

    const salesIds = [3, 4, 5, 6, 8, 9, 2, 7];
    for (let oid = 1; oid <= 800; oid++) {
      // orders cluster a little towards the end of each year
      const day = Math.floor(Math.pow(rnd(), 0.9) * spanDays);
      const ordered = addDays(start, day);
      const c = pick(customers);
      const required = addDays(ordered, between(14, 28));
      const shipped = ordered > cutoff ? null : addDays(ordered, between(1, 12));
      await ins('Orders', ['CustomerID', 'EmployeeID', 'OrderDate', 'RequiredDate', 'ShippedDate', 'ShipVia', 'Freight', 'ShipName', 'ShipAddress', 'ShipCity', 'ShipRegion', 'ShipPostalCode', 'ShipCountry'],
        [c.id, pick(salesIds), isoDate(ordered), isoDate(required), shipped ? isoDate(shipped) : null, between(1, 3), Math.round((2 + rnd() * rnd() * 160) * 100) / 100,
          c.company, c.address, c.city, nul(c.region), c.postal, c.country]);
      const lines = between(1, 5), seen = new Set<number>();
      while (seen.size < lines) seen.add(between(1, productRows.length));
      for (const p of seen) {
        const prod = productRows[p - 1]!;
        await ins('Order Details', ['OrderID', 'ProductID', 'UnitPrice', 'Quantity', 'Discount'],
          [oid, p, prod.price, between(1, 8) * pick([1, 1, 2, 5]), pick([0, 0, 0, 0.05, 0.1, 0.15, 0.25])]);
      }
    }
  });

  for (const [name, sql] of QUERIES) {
    const problem = await queries.check(sql);
    if (problem) throw new Error(`Vibe Traders query '${name}': ${problem}`);
    await queries.save({ name, sql });
  }

  await vdb.saveObject('module', 'Utility Functions', UTILITY_FUNCTIONS);
  await createVibeTradersForms(vdb);
  await createVibeTradersReports(vdb);
  // startup: the Main Menu opens with the database and the window is titled after the company (Tools > Startup...)
  await saveStartup(vdb, { ...DEFAULT_STARTUP, appTitle: 'Vibe Traders', displayForm: 'Main Menu' });
}
