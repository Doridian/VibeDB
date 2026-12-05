# VibeDB plan

## Decisions

- **Separate app.** VibeBasic is a git submodule in `vendor/vibebasic` on our fork's `vibedb` branch: a release tag
  (currently `v0.17.0`) plus small, upstreamable commits for the seams we need (see [UPSTREAM.md](UPSTREAM.md)), rebased
  on purpose when we bump.
- **Desktop only** (Tauri 2 + rusqlite). The `DatabaseApi` seam leaves room for a WASM SQLite build later.
- **No macro language.** Automation is VBA only. We keep a startup-form option and a switchboard generator, and both
  produce plain VBA.
- **SQL is about the vibes.** Jet SQL is translated to SQLite loosely. We aim for common syntax, not exact semantics.
- **One file per database.** A `.vdb` file is a single SQLite database: user tables plus `vdb_*` system tables that hold
  forms, reports, queries, modules and the field metadata SQLite cannot express (Caption, Format, Input Mask,
  Validation Rule, Lookup settings…).
- **Original look and naming.** The late-90s database-tool feel, but no third-party product names, icons or trade dress.

## What VibeBasic gives us (findings from the research spike)

| Area | Finding | Effect on the plan |
|---|---|---|
| Language core (`src/lang`, ~all of the interpreter) | **No imports from outside `src/lang`.** The only seam is the `Host` / `VBObject` interface in `src/lang/host.ts` | Easy to embed |
| Bang syntax | `rs!Field` and `rs![Order Date]` are already lexed and parsed (`lexer.ts`, `exprParser.ts`) | `Forms!F!C` and `Me!Field` only need host objects |
| DAO / ADO | `src/run/data/`: `dbObjects.ts` (Database, Recordset, Execute, OpenRecordset, ADODB.*), `recordset.ts` (~1k lines), `criteria.ts` (Find/Filter) | `CurrentDb` is mostly wiring |
| Data binding | The Data/Adodc controls bind `DataSource`/`DataField` controls, save on move, Update and unload (`dataControl.ts`) | A working model for the form record source |
| Run session | `RunSession` (`src/run/session.ts`) is the Host; `resolveName`, `createObject` and `objectFactory` are public and can be overridden | `AccessSession extends RunSession` adds `DoCmd`, `CurrentDb`, `Application`, `Forms`, `Reports` |
| Form hosting | `InlineFormHost` draws forms as Win98 window divs inside one container; `TauriFormHost` uses one OS window per form | We use the inline host: forms open as MDI children of the main window |
| Rendering | `src/controls/render.ts`: `renderControl` / `renderFormSurface` work per `ControlDef` in `design` and `run` mode, with no IDE coupling | Shared by our designer, sections and continuous-form rows |
| Designer | `src/ide/designer.ts` is coupled to `IdeState` / `IdeActions`; the geometry in `designerLogic.ts` and `model/geometry.ts` is pure | We write our own section-aware designer on top of the pure parts |
| Control registry | `ControlType` is a **closed union** and `CONTROL_TYPES` a closed `Record` (`src/model/types.ts`, `controls.ts`) | Most of our controls map onto existing types (TextBox, Label, ComboBox, ListBox, CheckBox, OptionButton, Frame→Option Group, CommandButton, Image, Line, Shape, SSTab→Tab). Subform and Toggle Button need an upstream PR that opens the registry, or our own placeholders |
| Printing | `printing.ts` / `printView.ts`: page-sized print jobs, GfxOps, a Win98 Print Preview | Reports reuse the output pipeline and only add band layout |
| Rust | One crate (`app_lib`) whose modules are private; `db.rs` depends only on external crates plus `tauri::State` | Include `db.rs`, `files.rs` etc. with `#[path = "../vendor/..."]` in our own crate, or upstream `pub mod`. rusqlite's `functions` feature gives us IIf/Nz/DateAdd in SQL |
| `.mdb` import | `mdb-reader` (npm, MIT, v3.2.2, maintained Nov 2026) reads Jet 3/4 and ACE tables | Import is cheap. Saved queries can be rebuilt from `MSysQueries`; forms cannot be imported |

## Status

| Phase | State | Notes |
|---|---|---|
| 0 Integration skeleton | **Done** (2026-12-05) | Tauri crate reusing VibeBasic's Rust modules; MDI shell and Database Window; `.vdb` container; modules in VibeBasic code windows; Run Sub with `CurrentDb`; Immediate window; read-only table view; browser harness (sql.js) and headless screenshots. Took about 35 min wall clock with 3 sub-agents. See [DEVELOPMENT.md](DEVELOPMENT.md) and [UPSTREAM.md](UPSTREAM.md). VibeBasic now tracks our fork (branch `vibedb`) with upstreamable patches: modules run through VibeBasic's RunController (break mode, stepping, breakpoints, Locals/Watch/Call Stack, Edit and Continue), `Option Compare Database`, Ctrl+G in code windows, foreign keys enforced on every connection with error 3201. Gaps: CURRENCY values reach code as Double; the Rust crate still includes VibeBasic's modules by `#[path]` (UPSTREAM.md #3, #6). |
| 1 `.vdb` container and schema | **Done** (2026-12-05) | `src/schema/`: data types and field properties, declared types both SQLite and VibeBasic read correctly, CHECK/NOT NULL/DEFAULT enforcement in the file itself, AutoNumber (rowid or trigger); `SchemaStore` reads any table (also ones SQL made) and changes designs by rebuild with conversions, loss warnings, carried foreign keys and triggers, and a refusal for SQL it cannot reproduce; renames via ALTER TABLE so references follow. A Sonnet review found data-loss bugs that are fixed and tested. No UI yet (that is phase 2). Validation rules (`src/schema/ruleSql.ts`, 2026-12-05): field and table Validation Rules of common shapes (comparisons, And/Or/Not, Between, In, Like, Is [Not] Null, `<>`; table rules over [fields]) are CHECK constraints in the file (`vdbf.<field>`, `vdbt.rule`), so raw SQL and programs are refused with error 3317; a redesign that adds a rule existing data breaks is refused with a clear 3317 error (no "test with new rule?" prompt). Gaps: rules with Date()/Now()/Time() or other functions stay app-only (datasheet and forms); a table made before this change gets its CHECK only when it is next rebuilt. |
| 2 Table Design and Datasheet | **Done** (2026-12-05) | `src/tableDesign/`: field grid, General/Lookup property sheet with hints, Primary Key, Indexes and Table Properties dialogs, save with name and key prompts and data-loss confirmation. `src/datasheet/`: virtualised editable grid (100k rows), record selectors, new-record row with Default Values, Esc undo, save on leaving a record, Format display, field/table Validation Rules, sort, Filter By Selection, Find, delete records, lookup combos (table, SQL or value list). Shared value handling in `src/schema/fieldValues.ts`. Built with 2 sub-agents (Opus: datasheet, Sonnet: designer) in about 40 min. Gap pass (2026-12-05, 2 Sonnet sub-agents): column widths, hidden and frozen columns saved per table (`TableDef.datasheet`); column select by header (Shift for ranges), Hide/Unhide Columns, Freeze/Unfreeze; non-modal Find with a Replace tab; Filter By Selection on part of a value (Like "sel*" / "*sel" / "*sel*"); Filter By Form with Or tabs; Input Mask enforced in the cell editor (`src/schema/inputMask.ts`, Password too); lookup auto-complete and re-read on focus; keys typed during a save kept; WITHOUT ROWID inserts with SQL-default keys; a read-only datasheet over a SELECT (`source`). Table Design: Create table by entering data (types inferred), a Table Wizard with six sample tables, property values checked as you type, Indexed for Memo/Hyperlink, Lookup for more types, empty rows between fields, a drop line when reordering. Gaps: validation rules can't call functions yet (phase 4); input masks apply to Text fields only; Filter By Form and Hide/Freeze are on context menus only (no toolbar button or Format menu yet). |
| 3 Relationships window | **Done** (2026-12-05) | `src/relationships/`: field lists, Show Table, drag a field to relate, Edit Relationships (integrity, cascades, type, join type), 1/∞ join lines, layout saved. `src/schema/relationships.ts`: enforced relationships are real SQLite foreign keys (ON UPDATE/DELETE CASCADE), written by rebuilding the related table; unenforced ones and names/join types live in `vdb_meta`; foreign keys SQL made show up too. Related tables and fields cannot be deleted; renaming a table or a referenced field keeps the relationships. Programs through CurrentDb enforce them. Built with 1 sub-agent (Sonnet: the window) in about 25 min. Gap pass (2026-12-05): one line per field pair, unique-index fields bold like the key, Edit Relationships stays open on problems, table copies (Customers_1) for self-joins, drop-target highlight. Gaps: with several copies of one table, a self-join always draws to the first copy; no Relationships report (phase 8). |
| 4 Queries | **Done** (2026-12-05) | `src/query/jetSql.ts`: Jet SQL to SQLite by translation only (no custom SQL functions needed): [names], "strings", #dates#, &, Like wildcards, IIf/Nz/Left/Mid/InStr/DateAdd/DateDiff/DatePart/Format ..., TOP n [PERCENT], SELECT INTO, INSERT, UPDATE/DELETE with joins, UNION, TRANSFORM/PIVOT, PARAMETERS; saved queries are inlined as WITH tables. `queryStore.ts`: parameters found from SQLite's "no such column" (EXPLAIN, nothing runs), a VIEW per select query without parameters (programs and lookups read queries like tables), stored SQL follows table renames. `queryRunner.ts`: Enter Parameter Value, result datasheets, action queries confirmed with their row count and rolled back on No. `src/query/design/`: Query Design view (QBE grid, joins, Totals, every query type, SQL view, SQL back into the grid). Validation rules may use Date()/Now()/Time(). Built with 1 sub-agent (Sonnet: the designer) while a second (Opus) fixed the gaps of phases 0-3 and patched the VibeBasic fork. Text comparisons ignore case like Jet: a string literal in `=`, `<>`, `<`, `>`, `<=`, `>=`, BETWEEN or an IN list, and ORDER BY / GROUP BY items, get `COLLATE NOCASE` (numbers are left alone so indexes keep working). Gaps: case-insensitivity does not reach comparisons of two columns, parameters (`= [Enter name]`) or DISTINCT/UNION, and indexes and UNIQUE stay case-sensitive; StDev and ^ are not supported; results of queries are read-only; programs' own SQL (CurrentDb.Execute) is not translated yet (phase 7, with QueryDefs); Design view cannot show WHERE groups mixing fields, PIVOT ... IN or UNION (SQL view only); grid columns cannot be dragged to reorder. |
| Sample database | **Done** (2026-12-05) | `src/demo/vibeTraders.ts`: **Vibe Traders**, a fictional importer of teas, snacks, retro computer parts and desk gadgets, built through SchemaStore, RelationshipStore and QueryStore (8 tables with captions, formats, validation rules, indexes; 8 enforced relationships with a saved layout; deterministic data: ~2,400 order lines over 800 orders, 90 customers; 11 saved queries including a parameter query, a crosstab, TOP 10 and an UPDATE; the module `Utility Functions`). Help > Sample Database... builds it into a chosen file; `dev.html?demo` builds `/dev/demo.vdb`. Forms and reports are added once phases 5 and 8 exist. Query result columns show the Format, Decimal Places and Caption of the table field they come from (also through saved queries and Sum/Min/Max/Avg/First/Last/Nz), CCur(...) as Currency (`src/query/resultColumns.ts`, read from the Jet SELECT list, so `*` columns and expressions other than CCur show General). Gaps: DLookup-style domain functions wait for phase 7, so the module reads through recordsets. |

## Phases (agent hours)

The **Before** column is the first estimate; **Now** is after the research.

| # | Phase | Scope | Before | Now |
|---|---|---|---|---|
| 0 | Integration skeleton | Vite aliases into the submodule, our own Tauri crate that includes VibeBasic's Rust modules by path, MDI frame, Database Window, running one VBA module against a `.vdb` | 6–10 | 5–8 |
| 1 | `.vdb` container and schema | `vdb_*` system tables, the type mapping (AutoNumber, Currency, Yes/No, Memo, Number sizes…), ALTER by table rebuild, metadata API | 8–12 | 8–12 |
| 2 | Table Design and Datasheet | Field grid with General/Lookup properties; virtualized datasheet with edit-in-place, the new-record row, record selectors, nav bar, sort/filter by selection, Find, validation, lookup combos | 14–20 | 12–18 |
| 3 | Relationships window | Field lists, drag-to-join, referential integrity with cascades (FKs and triggers) | 5–8 | 5–8 |
| 4 | Queries | A loose Jet→SQLite translator plus SQL functions in Rust; QBE grid, Totals, parameters, action queries, crosstab, SQL view | 18–28 | 12–18 |
| 5 | Form designer | Our own designer on `render.ts` and the pure geometry: sections, Field List drag, tabbed property sheet, Expression Builder, `[Event Procedure]`, AutoForm and Form Wizard, subforms with link fields; upstream PR to open the control registry | 20–30 | 20–30 |
| 6 | Form runtime | `AccessSession extends RunSession`, a record-source cursor based on the Data-control binding; Single, Continuous and Datasheet views; dirty tracking; calculated controls; combo bound column and column widths; subform sync; Filter/OrderBy; the form event order | 20–30 | 18–28 |
| 7 | VBA object model | `DoCmd`, `Application`, `CurrentDb` with TableDefs/QueryDefs on top of `dbObjects.ts`, `Forms!` and `Reports!`, DLookup/DSum/DCount and Nz, form and report class modules | 20–30 | 14–22 |
| 8 | Reports | Bands, grouping and sorting, Can Grow/Shrink, Keep Together, `[Page] of [Pages]`, Report Wizard; reuses the print pipeline and preview; PDF export | 16–24 | 14–20 |
| 9 | Startup and switchboard | Startup form and options, a switchboard generator that writes VBA (no macro language) | 6–10 | 2–4 |
| 10 | Import and export | CSV/text both ways, `.mdb`/`.accdb` tables and queries via `mdb-reader`, export to plain SQLite | 8–14 | 6–10 |
| 11 | AI | Reusing VibeBasic's `ai_chat` and SSE: a "describe your database" wizard, natural language to query | 6–10 | 6–10 |
| 12 | Packaging and polish | A runtime-only build, original sample database, docs, CI | 8–12 | 8–12 |
| | Upstream and integration buffer | Tag bumps, upstream PRs | 25–35 | 20–30 |
| | **Total** | | **180–275** | **150–230** |

### Milestones

- **M1, a working database** (phases 0–4): **42–64 h**. Tables, relationships, datasheets, queries.
- **M2, forms and code** (phases 5–7): **+52–80 h, 94–144 h cumulative**. Bound forms that run VBA.
- **M3, the full package** (phases 8–12 plus buffer): **+56–86 h, 150–230 h cumulative**.

## Risks

1. **Continuous forms.** VibeBasic has one control object per control, but a continuous form repeats the detail section
   per row while `Me!Ctl` means the current row. Plan: render inactive rows as display-only and keep live control
   objects only on the current row (the classic tools do the same). This is the biggest unknown in phase 6.
2. **The closed control registry.** If upstream does not want to open it, we keep Subform and Toggle Button as our own
   types outside the registry, which costs about 3–5 h more in phases 5 and 6.
3. **Upstream churn.** v0.17 is about 6 weeks old and gets pushes daily. We stay pinned to tags and touch only
   `src/lang`, `src/run`, `src/controls`, `src/ui98`, `src/model` and `src/backend`.
4. **Form event order.** Current, BeforeUpdate, AfterUpdate, BeforeInsert, Dirty… This is what makes it feel authentic.
   We'll keep a test suite of expected event traces.
