use crate::{error, Result};
use std::{ffi::c_void, sync::OnceLock};
use tauri::Manager;

// Reuse the packaged script bytes only. Each WKWebView still gets a fresh
// parser, heap and website data store. Vite serves its own assets in dev.
static LUTE: OnceLock<Option<Vec<u8>>> = OnceLock::new();

// with_webview dispatches on the UI thread. The child has no Tauri IPC.
#[tauri::command]
pub fn editor_message(window: tauri::WebviewWindow, message: String) -> Result<()> {
    extern "C" {
        fn almanac_editor(
            view: *mut c_void,
            data: *const u8,
            length: usize,
            lute: *const u8,
            lute_length: usize,
        );
    }
    let lute = LUTE.get_or_init(|| {
        if cfg!(dev) {
            return None;
        }
        window
            .app_handle()
            .asset_resolver()
            .get("vditor/dist/js/lute/lute.min.js".into())
            .filter(|asset| asset.mime_type.contains("javascript"))
            .map(|asset| asset.bytes)
    });
    let script = lute.as_deref().unwrap_or_default();
    window
        .with_webview(move |view| unsafe {
            almanac_editor(
                view.inner(),
                message.as_ptr(),
                message.len(),
                script.as_ptr(),
                script.len(),
            );
        })
        .map_err(error)
}
