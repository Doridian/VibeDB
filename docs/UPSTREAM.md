# Upstream notes (VibeBasic)

Things we work around today that would be better as small changes in VibeBasic. Each one says what we do now.

| # | Area | Issue | Workaround now | Proposed upstream change |
|---|---|---|---|---|
| 1 | `src/ide/runController.ts` | `RunController.prepare` hard-codes `new RunSession(...)`, so a host cannot add global objects (`CurrentDb`, `DoCmd`) and still use the full run/break/debug state machine. | We construct `AccessSession extends RunSession` ourselves (`src/vba/vbaWorkspace.ts`). We lose break mode, stepping and Edit and Continue until this is solved. | A `sessionFactory` (or `createSession`) option in `RunOptions`, and a way to run a given procedure instead of the startup object. |
| 2 | `src/model/types.ts`, `src/model/controls.ts` | `ControlType` is a closed union and `CONTROL_TYPES` a closed `Record`. | Not hit yet (phase 5). | A registry that hosts can extend with their own control types. |
| 3 | `src-tauri/src/lib.rs` | All modules are private to the `app_lib` crate. | `#[path]` includes in our crate, plus stubs for `embedded` / `make_app`, which `appinfo` refers to. | `pub mod` for the reusable modules, or a library crate split from the app. |
| 4 | `src/ide/codeWindow.ts` | CodeMirror's `searchKeymap` binds Mod-g (Find Next), so Ctrl+G (View > Immediate Window) opens the search panel when a code window has focus. This affects VibeBasic itself too. | A capture-phase Ctrl+G handler in `src/shell/shell.ts`. | Drop Mod-g from the code window's keymap; F3 stays Find Next. |
| 5 | Language (`src/lang/parseStatements.ts`) | `Option Compare Database`, the first line of every classic database module, is a syntax error ("Expected: Binary or Text"), so modules pasted from old databases won't run. | New modules start with `Option Explicit` only. | Accept `Option Compare Database`, treated like Text. |
| 6 | `src/run/data/dbValues.ts` `toVB` | A CURRENCY column's value reaches code as a Double (`TypeName(rs!Price.Value)` is "Double"; classic DAO gives "Currency"). | None; arithmetic still works. | Return a Currency-typed value for the `currency` kind. |
| 7 | `src-tauri/src/db.rs` `map_err` | A foreign key violation ("FOREIGN KEY constraint failed") comes back as 3317 (the CHECK/validation number); the classic engine says 3201 ("You cannot add or change a record because a related record is required"). | None; programs that test for 3201 will not match. | Map "foreign key" to 3201 (and the same in the TypeScript test doubles). |
