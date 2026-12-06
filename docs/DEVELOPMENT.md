# Developing VibeDB

## Setup

```bash
git clone --recurse-submodules git@github.com:Doridian/VibeDB.git
cd VibeDB
nix develop            # or `direnv allow` (.envrc uses the flake): node 24, Rust, WebKitGTK 4.1 ...
npm install
```

Outside Nix you need Node 24+, Rust 1.94+ and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/).

## Running

| Command | What |
|---|---|
| `npm run tauri dev` | The desktop app with hot reload (Vite on port 1430). |
| `npx tauri build --debug --no-bundle` | A debug binary at `src-tauri/target/debug/vibedb`. `vibedb path/to/db.vdb` opens that database. |
| `npm run dev`, then open `http://localhost:1430/dev.html?sample` | **Browser harness**: the real UI on an in-browser SQLite (sql.js, `src/dev/`), so Playwright can drive it. `?sample` (re)creates `/dev/sample.vdb`; `?demo` builds the Vibe Traders sample at `/dev/demo.vdb` and opens it; `dev.html#/dev/x.vdb` opens a file. Files persist in IndexedDB. |
| `scripts/xshot.sh out.png db.vdb ["xdotool cmd" ...]` | **Headless screenshots of the desktop app** in a virtual X server (it never opens on your own display). Needs the debug build. Under Xvfb, WebKitGTK reports Alt on function keys, so use the toolbar or menus instead of F5. |

## Tests

| Command | What |
|---|---|
| `npm run typecheck` | `tsc` over `src/`, `tests/` and the VibeBasic files they import. |
| `npm test` | vitest (jsdom). `tests/support/nodeSqliteDb.ts` mirrors VibeBasic's Rust `db.rs` on `node:sqlite`, so programs run headless against real SQLite files. |
| `npm run test:rust` | The Tauri crate, including the VibeBasic modules it compiles in. |

## Layout

```
src/
  main.ts            desktop entry: Shell + TauriVdbApi
  backend/vdbApi.ts  the designer's database connections (vdb_* commands)
  db/vdbFile.ts      the .vdb container: system tables, object store, serialized transactions
  schema/            tables: data types and field properties (types.ts), SQL for them (ddl.ts), reading and rebuilding
                     tables (schemaStore.ts), values between database and user (fieldValues.ts)
  tableDesign/       Table Design view: DOM-free model (designModel.ts), properties per type, save flow, window
  datasheet/         Datasheet view: data layer (datasheetData.ts), virtualised grid, lookups, Find
  relationships/     Relationships window: layout model, field lists and join lines, dialogs (data side: schema/relationships.ts)
  query/             queries: Jet SQL to SQLite (jetSql.ts), saved queries and views (queryStore.ts), running them (queryRunner.ts),
                     the Query Design view (design/)
  forms/             the stored form (formModel.ts, shared with the runtime); design/: Form Design (DOM-free operations in
                     designOps.ts, property sheet data in propertyDefs.ts, event signatures and stubs in eventProcs.ts, the
                     window in formDesign.ts, palettes, Form Wizard, the shell glue in formShell.ts); run/: Form view
                     (formRuntime.ts: records, buffer, events, views; formObjects.ts: Me and its controls; formModule.ts +
                     calc.ts: calculated controls as hidden VBA functions; toVb.ts: controls as VibeBasic ControlDefs for its
                     renderer; formRecords.ts: record source, Filter/OrderBy/link scope)
  reports/           reports: the stored report (reportModel.ts), the band layout engine (engine.ts, expr.ts for expressions over
                     VibeBasic's parser and built-ins, textMetrics.ts for wrapping), records (reportData.ts), Print Preview (preview.ts,
                     pageView.ts), PDF writer (pdf.ts), Report Wizard and AutoReport (reportWizard.ts, build.ts), the shell glue (reportShell.ts),
                     Me / Reports! and event procedures (reportObject.ts), Report Design's flavor and Sorting and Grouping (design/)
  startup/           Tools > Startup... (startupOptions.ts, startupDialog.ts) and the Switchboard Manager (switchboard.ts: model, table,
                     form and VBA generator; switchboardManager.ts: dialogs). AutoExec is run by VbaWorkspace.runStartup
  demo/              the Vibe Traders sample database (vibeTraders.ts), built through the stores; Help > Sample Database
  ai/                AI features on VibeBasic's aiChat (settings: Tools > AI Settings opens its Options AI tab; keys never go
                     into a .vdb). prompts.ts holds every prompt; proposal.ts validates and repairs the model's schema JSON;
                     build.ts builds it through SchemaStore/RelationshipStore/QueryStore (File > New Database from Description);
                     nlQuery.ts + the "Ask..." button of Query Design; aiFeatures.ts is what the shell calls (and Ask AI About
                     Code, which adds the object model and schema to VibeBasic's code prompt); client.ts streams with a cancellable
                     dialog; fakeAi.ts is the no-network provider (dev.html?fakeai, tests/ai.test.ts)
  shell/             main window, Database Window, icons
  vba/               AccessSession (RunSession + the global objects + open forms), CurrentDb with Jet SQL and TableDefs/QueryDefs
                     (dao.ts), DoCmd/Forms/Screen/Application/CurrentProject (accessObjects.ts), constants and the hidden Nz/DLookup
                     module (builtins.ts), the module workspace (code windows, Run Sub, the Immediate window, form modules, openForm)
  importExport/      File > Get External Data / Export: CSV parser and writer (csv.ts), the Text Import Wizard (textImport*.ts), Access import
                     through mdb-reader (mdbImport.ts), .vdb / SQLite import (vdbImport.ts), CSV and plain-SQLite export (exportData.ts)
  dev/               browser harness (sql.js); not part of the production build
src-tauri/           the Tauri crate; compiles VibeBasic's Rust modules in by #[path] and adds src/vdb.rs
vendor/vibebasic/    VibeBasic (our fork's `vibedb` branch: a release tag plus our patches); imported as `@vb/...`
```

## Working with VibeBasic

- Import its sources as `@vb/<path>` (alias in `vite.config.ts` and `tsconfig.json`).
- `vendor/vibebasic` tracks our fork (`origin` = Doridian/VibeBasic, branch `vibedb`; `upstream` = Stigern/VibeBasic).
  Patches are small, upstreamable commits on `vibedb` in VibeBasic's own style, with its tests green (run them inside the
  submodule after `npm ci` there, e.g. `nix develop ../.. -c npx vitest run`, then delete its `node_modules` again so Vite
  and tsc do not pick up a second copy of CodeMirror). Push `vibedb`, commit the submodule pointer here, and list the
  change in [UPSTREAM.md](UPSTREAM.md).
- Bumping it: rebase `vibedb` onto the new upstream tag (`git -C vendor/vibebasic fetch upstream --tags && git -C
  vendor/vibebasic rebase vX.Y.Z`), then run all three test commands and compare `vendor/vibebasic/src-tauri/src/lib.rs` with ours: new commands must be registered in
  `src-tauri/src/lib.rs` and `src-tauri/src/app_commands.rs`.
- **Tables**: SQLite's own schema is the truth for structure (columns, primary key, indexes, NOT NULL), so tables that SQL
  or a program changes show up as they are; `vdb_tabledefs` adds what SQLite cannot express. Declared types are chosen
  for both SQLite's affinity and VibeBasic's `fieldKind` (VARCHAR(n), LONGTEXT, DATETIME, YESNO, CURRENCY ...). Design
  changes rebuild the table in one transaction (`SchemaStore.alter`); `planAlter` lists what would be lost first.
- The program's database connections (VibeBasic's `db_*`) are closed at the end of every run; the designer's own
  connection (`vdb_*`) is separate for that reason. Both use WAL on the same file.
- **Forms in Form view** (`src/forms/run/`): opening a form starts a program through VbaWorkspace's RunController (so the
  error dialog, break mode and breakpoints work) with every form's module compiled in as a form module `Form_<name>`
  (the code window's text when the workspace has it open, else FormDef.code), a companion `VdbCalc_<name>` module with
  the calculated controls' functions (same `Me`), and the hidden builtins module (`src/vba/builtins.ts`: Nz, DLookup and
  the other domain aggregates, SysCmd). The program keeps
  running while a form is open; further forms open in the same session. Controls are VibeBasic's `renderControl` views in
  our own window; `FormRuntime` owns records, buffer and events, and `Me` / controls are our own VBObjects.
- **Import and export** (`src/importExport/`): other databases are read through a second connection of the same `VdbApi`
  (no ATTACH, so it behaves the same on Rust SQLite and sql.js). `mdb-reader` needs a `Buffer`: `openMdb` imports the
  `buffer` package on demand and both load only when an Access file is imported (separate chunks in `vite build`). In the
  browser harness a text file for the Text Import Wizard is `localStorage['vibebasic.fs:<path>']`; the file prompt takes any typed name.
- **The object model** (`src/vba/`): `AccessSession.resolveName` answers `Me` and the form's controls first, then the
  global objects (`CurrentDb`, `DoCmd`, `Forms`, `Screen`, `Application`, `CurrentProject`, `VibeDBHost` behind the
  builtins), then VibeBasic's. Programs' SQL is Jet SQL: `prepareJet` (dao.ts) translates it with the QueryStore (saved
  queries inlined, parameters found) and the statement runs on the program's own connection. Host members that must
  read the database (TableDefs, RecordCount, AllForms) return Promises from `getMember`/`callMethod`; the interpreter
  awaits them. DoCmd verbs without a form name act on the form whose code runs (`currentForm`), else the active window's.
  The Immediate window calls `VbaWorkspace.immediateTarget()`: the running program, or a program started for the line.
- **Reports** (`src/reports/`): `layoutReport(def, data)` is pure (no DOM, no database): it returns pages of primitives in
  twips, which the preview draws as DOM, `printLayout` prints and `reportPdf` writes. Text is wrapped with built-in
  Helvetica metrics; the preview uses Arial / Liberation Sans (metric-compatible), so line breaks agree everywhere. A
  report reading `[Pages]` is laid out twice. The engine is a generator: `layoutReport` answers its hook requests
  (Format, Print, NoData, Page) at once, `layoutReportAsync` awaits them, so VBA event code can run per band while the
  engine stays pure; event code changes `LiveProps` (control and section properties) that the engine reads. `Me` /
  `Reports!X` is a `ReportObject` (`reportObject.ts`); `ReportEvents` fires the module's procedures. `ReportShell.render`
  asks the host (`withCode` → `VbaWorkspace.withReport`) for the events: the running program, or one started for the report
  (an `AccessContext.task`), kept alive while the preview is open (`AccessSession.openReports`).
- **Form and Report Design** share one window (`src/forms/design/formDesign.ts`) parameterised by a `DesignFlavor`
  (`flavor.ts`; reports: `src/reports/design/reportFlavor.ts`). A report is handed to it as a FormDef (same controls;
  sections looked up by `id` before `kind`, see `formModel.section`), so designOps, palettes and undo work unchanged.

- **Startup** (`src/startup/`): options live in `vdb_meta['startup']`. `Shell.openPath` applies them (`applyStartup`: window title,
  status bar, toolbar, hidden design menus, Database Window, shortcut menus) and then `VbaWorkspace.runStartup(form)` starts
  a program that opens the Display Form and runs `AutoExec` (a Public Sub/Function of a standard module). Shift (tracked
  on key and mouse events) or `{ bypassStartup: true }` (harness: `?noStartup`) skips all of it. The Switchboard Manager only
  writes the table `Switchboard Items` and the form `Switchboard`; the form's code needs nothing but `DoCmd` and `Application.Run`.
- **Form windows**: PopUp forms get a z-index above ordinary windows, Modal ones (and acDialog) a veil; BorderStyle/ControlBox/
  CloseButton/MinMaxButtons shape the title bar (`FormRuntime.chrome`), and DoCmd.Maximize/Minimize/Restore go through
  `FormRuntime.setWindowState`. Tab Control pages are VibeBasic SSTab pages (`ControlDef.tab`); `Me!Tab.Value` is the page index.
