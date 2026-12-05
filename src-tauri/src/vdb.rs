//! The designer's database connections (Database Window, table designer ...), separate from the running program's.
//!
//! VibeBasic's frontend calls `db_reset` at the end of every run, which closes every connection in `db::Databases`. The
//! designer keeps its own connection to the open .vdb file, so it lives in its own state (`VdbDatabases`) that a run never
//! touches. Same engine, argument names, JSON conventions and "<number>|<message>" errors as db.rs's `db_*` commands.

use serde_json::Value;
use tauri::State;

use crate::db::{Databases, ExecResult, QueryResult};
use crate::io_util::off_main;

/// The designer's connections; managed apart from `db::Databases`, and with no reset command.
#[derive(Default, Clone)]
pub struct VdbDatabases(pub Databases);

#[tauri::command]
pub async fn vdb_open(dbs: State<'_, VdbDatabases>, path: String) -> Result<u32, String> {
  let dbs = dbs.inner().0.clone();
  off_main(move || dbs.open(&path)).await
}

#[tauri::command]
pub async fn vdb_query(dbs: State<'_, VdbDatabases>, id: u32, sql: String, params: Vec<Value>) -> Result<QueryResult, String> {
  let dbs = dbs.inner().0.clone();
  off_main(move || dbs.query(id, &sql, &params)).await
}

#[tauri::command]
pub async fn vdb_execute(dbs: State<'_, VdbDatabases>, id: u32, sql: String, params: Vec<Value>) -> Result<ExecResult, String> {
  let dbs = dbs.inner().0.clone();
  off_main(move || dbs.execute(id, &sql, &params)).await
}

#[tauri::command]
pub async fn vdb_close(dbs: State<'_, VdbDatabases>, id: u32) -> Result<(), String> {
  dbs.0.close(id);
  Ok(())
}

/// The new transaction level.
#[tauri::command]
pub async fn vdb_begin_trans(dbs: State<'_, VdbDatabases>, id: u32) -> Result<u32, String> {
  let dbs = dbs.inner().0.clone();
  off_main(move || dbs.begin(id)).await
}

/// The level left.
#[tauri::command]
pub async fn vdb_commit_trans(dbs: State<'_, VdbDatabases>, id: u32) -> Result<u32, String> {
  let dbs = dbs.inner().0.clone();
  off_main(move || dbs.end_trans(id, true)).await
}

/// The level left.
#[tauri::command]
pub async fn vdb_rollback_trans(dbs: State<'_, VdbDatabases>, id: u32) -> Result<u32, String> {
  let dbs = dbs.inner().0.clone();
  off_main(move || dbs.end_trans(id, false)).await
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::json;

  fn temp_db() -> (tempfile::TempDir, String) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("test.vdb").to_string_lossy().into_owned();
    (dir, path)
  }

  #[test]
  fn create_insert_query() {
    let (_dir, path) = temp_db();
    let dbs = VdbDatabases::default();
    let id = dbs.0.open(&path).unwrap();
    dbs.0.execute(id, "CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)", &[]).unwrap();
    let r = dbs.0.execute(id, "INSERT INTO t (name) VALUES (?)", &[json!("Ann")]).unwrap();
    assert_eq!(r.rows_affected, 1);
    let q = dbs.0.query(id, "SELECT id, name FROM t", &[]).unwrap();
    assert_eq!(q.columns, vec!["id", "name"]);
    assert_eq!(q.rows, vec![vec![json!(1), json!("Ann")]]);
    assert_eq!(dbs.0.begin(id).unwrap(), 1);
    assert_eq!(dbs.0.end_trans(id, false).unwrap(), 0);
    dbs.0.close(id);
    assert!(dbs.0.query(id, "SELECT 1", &[]).unwrap_err().starts_with("3420|"));
  }

  #[test]
  fn a_program_reset_leaves_designer_connections_open() {
    let (_dir, path) = temp_db();
    let program = Databases::default();
    let designer = VdbDatabases::default();
    let d = designer.0.open(&path).unwrap();
    let p = program.open(&path).unwrap();
    program.reset();
    assert!(program.query(p, "SELECT 1", &[]).is_err());
    assert_eq!(designer.0.query(d, "SELECT 1", &[]).unwrap().rows, vec![vec![json!(1)]]);
  }
}
