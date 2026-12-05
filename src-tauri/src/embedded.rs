//! VibeDB has no "Make app" / embedded-project feature. This stands in for VibeBasic's `embedded` module: the commands its
//! frontend backend calls, answering as the plain IDE does, plus what the included `appinfo` module needs.

#[cfg(target_os = "macos")]
use std::path::Path;
use tauri::{AppHandle, Runtime};

/// No embedded project, ever.
#[tauri::command]
pub fn get_embedded_project() -> Option<String> {
  None
}

#[tauri::command]
pub fn quit_app<R: Runtime>(app: AppHandle<R>) {
  app.exit(0);
}

/// The IDE has no made-app folder (the frontend maps None to "").
#[tauri::command]
pub fn get_app_dir() -> Option<String> {
  None
}

#[tauri::command]
pub fn get_app_name() -> Option<String> {
  None
}

/// Used by `appinfo` (log file owner): never a made app.
#[cfg(not(target_os = "macos"))]
pub fn app_name() -> Option<String> {
  None
}

/// Used by `appinfo` on macOS only.
#[cfg(target_os = "macos")]
pub fn bundle_display_name(_bundle: &Path) -> String {
  "VibeDB".into()
}
