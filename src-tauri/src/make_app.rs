//! Stands in for VibeBasic's `make_app` module: VibeDB cannot make stand-alone apps. Provides the commands the frontend
//! backend calls and the few helpers the included `appinfo` module uses.

#[cfg(target_os = "macos")]
use std::path::{Path, PathBuf};

const UNSUPPORTED: &str = "Make app is not supported in VibeDB.";

#[tauri::command]
pub async fn make_app() -> Result<(), String> {
  Err(UNSUPPORTED.into())
}

#[tauri::command]
pub async fn can_make_app() -> Result<(), String> {
  Err(UNSUPPORTED.into())
}

/// Identifier a made app would have; only the log owner of `appinfo` asks (never reached: there are no made apps).
#[allow(dead_code)]
pub fn bundle_id_for(name: &str) -> String {
  format!("network.foxden.vibedb.app.{}", name.to_lowercase().replace(|c: char| !c.is_ascii_alphanumeric(), "-"))
}

#[cfg(target_os = "macos")]
pub fn bundle_from_exe(_exe: &Path) -> Result<PathBuf, String> {
  Err(UNSUPPORTED.into())
}
#[cfg(target_os = "macos")]
pub fn current_bundle() -> Result<PathBuf, String> {
  Err(UNSUPPORTED.into())
}
