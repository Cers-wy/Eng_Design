use crate::store::{error, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use tauri::{ipc::Response, Manager};

const SIDE: u32 = 256;
const PIXELS: usize = (SIDE * SIDE * 4) as usize;

pub struct AppIconFile(pub PathBuf);

fn valid(bytes: &[u8]) -> bool {
    bytes.len() == PIXELS && bytes.chunks_exact(4).any(|pixel| pixel[3] != 0)
}

fn read(path: &Path) -> Result<Option<Vec<u8>>> {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(error(e)),
    };
    let mut bytes = Vec::new();
    file.take((PIXELS + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(error)?;
    Ok(valid(&bytes).then_some(bytes))
}

fn store(path: &Path, data: Option<&[u8]>) -> Result<()> {
    if let Some(data) = data {
        let folder = path
            .parent()
            .ok_or_else(|| "无法定位图标保存目录。".to_string())?;
        let mut tmp = tempfile::NamedTempFile::new_in(folder).map_err(error)?;
        tmp.write_all(data).map_err(error)?;
        tmp.as_file().sync_all().map_err(error)?;
        tmp.persist(path).map_err(error)?;
    } else {
        match fs::remove_file(path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(error(e)),
            _ => {}
        }
    }
    Ok(())
}

async fn apply(window: &tauri::WebviewWindow, bytes: Option<Vec<u8>>) -> Result<()> {
    #[cfg(target_os = "windows")]
    {
        let icon = match &bytes {
            Some(bytes) => tauri::image::Image::new_owned(bytes.clone(), SIDE, SIDE),
            None => window
                .app_handle()
                .default_window_icon()
                .cloned()
                .ok_or_else(|| "无法读取默认图标。".to_string())?,
        };
        let hwnd = window.hwnd().map_err(error)?.0 as usize;
        let (sender, receiver) = std::sync::mpsc::sync_channel(1);
        window
            .run_on_main_thread(move || {
                let _ = sender.send(crate::app_icon_windows::set(
                    hwnd as _,
                    bytes.as_deref(),
                    SIDE,
                ));
            })
            .map_err(error)?;
        tauri::async_runtime::spawn_blocking(move || {
            receiver.recv_timeout(std::time::Duration::from_secs(4))
        })
        .await
        .map_err(error)?
        .map_err(error)??;
        window.set_icon(icon).map_err(error)?;
    }
    #[cfg(target_os = "macos")]
    {
        extern "C" {
            fn almanac_dock_apply_icon(bytes: *const u8, side: u32) -> i32;
        }
        let (sender, receiver) = std::sync::mpsc::sync_channel(1);
        window
            .run_on_main_thread(move || {
                let ptr = bytes
                    .as_ref()
                    .map_or(std::ptr::null(), |bytes| bytes.as_ptr());
                // The byte buffer remains owned by this closure until AppKit copies it.
                let success = unsafe { almanac_dock_apply_icon(ptr, SIDE) } != 0;
                let _ = sender.send(success);
            })
            .map_err(error)?;
        let success = tauri::async_runtime::spawn_blocking(move || {
            receiver.recv_timeout(std::time::Duration::from_secs(4))
        })
        .await
        .map_err(error)?
        .map_err(error)?;
        if !success {
            return Err("无法更新 Dock 图标。".into());
        }
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let _ = (window, bytes);
    Ok(())
}

#[cfg(debug_assertions)]
pub fn development_icon(window: &tauri::WebviewWindow) -> Result<()> {
    let icon = tauri::include_image!("icons/dev/256x256.png");
    #[cfg(target_os = "macos")]
    {
        extern "C" {
            fn almanac_dock_apply_icon(bytes: *const u8, side: u32) -> i32;
        }
        // Tauri setup runs on the main thread. AppKit copies the pixels immediately.
        if unsafe { almanac_dock_apply_icon(icon.rgba().as_ptr(), SIDE) } == 0 {
            return Err("无法设置开发版图标".into());
        }
        let _ = window;
    }
    #[cfg(not(target_os = "macos"))]
    window.set_icon(icon).map_err(error)?;
    Ok(())
}

fn path(window: &tauri::WebviewWindow) -> Result<PathBuf> {
    if cfg!(debug_assertions) {
        return Err("开发版使用固定图标".into());
    }
    if window.label() != "main" {
        return Err("仅主窗口可修改图标。".into());
    }
    Ok(window.state::<AppIconFile>().0.clone())
}

#[tauri::command]
pub async fn load_app_icon(window: tauri::WebviewWindow) -> Result<Response> {
    let file = path(&window)?;
    let data = tauri::async_runtime::spawn_blocking(move || read(&file))
        .await
        .map_err(error)??;
    if data.is_some() {
        apply(&window, data.clone()).await?;
    }
    Ok(Response::new(data.unwrap_or_default()))
}

#[tauri::command]
pub async fn set_app_icon(window: tauri::WebviewWindow, rgba: Option<String>) -> Result<()> {
    let file = path(&window)?;
    let data = if let Some(input) = rgba {
        if input.len() != ((PIXELS + 2) / 3) * 4 {
            return Err("图标像素尺寸不正确。".into());
        }
        let bytes = STANDARD.decode(input).map_err(error)?;
        if !valid(&bytes) {
            return Err("图标必须包含可见像素。".into());
        }
        Some(bytes)
    } else {
        None
    };
    let existing = file.clone();
    let previous = tauri::async_runtime::spawn_blocking(move || read(&existing))
        .await
        .map_err(error)??;
    apply(&window, data.clone()).await?;
    let saved = tauri::async_runtime::spawn_blocking(move || store(&file, data.as_deref()))
        .await
        .map_err(error)?;
    if saved.is_err() {
        let _ = apply(&window, previous).await;
    }
    saved
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn icon_override_is_bounded_persistent_replaceable_and_removable() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("icon.rgba");
        assert!(read(&path).unwrap().is_none());
        let first = vec![255; PIXELS];
        assert!(valid(&first));
        assert!(!valid(&vec![0; PIXELS]));
        assert!(!valid(&vec![255; PIXELS + 1]));
        store(&path, Some(&first)).unwrap();
        assert_eq!(read(&path).unwrap(), Some(first));
        let second = vec![128; PIXELS];
        store(&path, Some(&second)).unwrap();
        assert_eq!(read(&path).unwrap(), Some(second));
        fs::write(&path, [1, 2, 3]).unwrap();
        assert!(read(&path).unwrap().is_none());
        store(&path, None).unwrap();
        assert!(!path.exists());
        store(&path, None).unwrap();
    }
}
