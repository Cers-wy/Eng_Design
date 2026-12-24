#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ai_access;
mod inspirations;
mod app_icon;
#[cfg(target_os = "windows")]
mod app_icon_windows;
mod data_location;
#[cfg(target_os = "macos")]
mod document_editor;
mod documents;
mod file_formats;
mod git_sync;
mod image_host;
mod library;
#[cfg(not(target_os = "windows"))]
mod menu;
mod numbers;
mod mcp;
mod package;
mod prototype_capture;
mod prototypes;
mod store;

use serde_json::Value;
use std::{
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};
use store::{error, read_file, Result, Save, Store};
use tauri::{ipc::Response, Emitter, Manager};

struct AppStore(Mutex<Store>);

async fn access<T: Send + 'static>(
    app: tauri::AppHandle,
    operation: impl FnOnce(&mut Store) -> Result<T> + Send + 'static,
) -> Result<T> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppStore>();
        let mut store = state.0.lock().map_err(error)?;
        let previous = store.db.total_changes();
        let result = operation(&mut store)?;
        if store.db.total_changes() != previous {
            store.mirror_warning = library::refresh(&store, false).err();
            if let Some(message) = &store.mirror_warning {
                let _ = app.emit("library-error", message);
            }
        }
        Ok(result)
    })
    .await
    .map_err(error)?
}

#[tauri::command]
async fn snapshot(app: tauri::AppHandle, scope: String, offset: Option<u32>) -> Result<Value> {
    access(app, move |store| {
        let mut snapshot = store.snapshot_page(&scope, offset.unwrap_or_default())?;
        let current_user = ["USER", "USERNAME", "LOGNAME"]
            .iter()
            .filter_map(|key| std::env::var(key).ok())
            .find(|name| !name.trim().is_empty())
            .unwrap_or_default();
        snapshot["currentUser"] = Value::String(current_user);
        Ok(snapshot)
    })
    .await
}

#[tauri::command]
async fn get_record(app: tauri::AppHandle, id: String) -> Result<Value> {
    access(app, move |store| store.workspace_record(&id)).await
}

#[tauri::command]
async fn work_links(app: tauri::AppHandle, id: String, offset: u32) -> Result<Value> {
    access(app, move |store| store.work_links(&id, offset)).await
}

#[tauri::command]
async fn search_workspace_records(app: tauri::AppHandle, query: String) -> Result<Vec<Value>> {
    access(app, move |store| store.search_workspace_records(&query)).await
}

#[tauri::command]
async fn save_record(app: tauri::AppHandle, save: Save) -> Result<String> {
    access(app, move |store| store.save(save)).await
}

#[tauri::command]
async fn move_schedule(app: tauri::AppHandle, id: String, days: i32) -> Result<usize> {
    access(app, move |store| store.move_schedule(&id, days)).await
}

#[tauri::command]
async fn remove_records(app: tauri::AppHandle, ids: Vec<String>) -> Result<()> {
    access(app, move |store| store.remove(ids)).await
}

#[tauri::command]
async fn convert_requirement(app: tauri::AppHandle, id: String) -> Result<String> {
    access(app, move |store| store.convert(&id)).await
}

#[tauri::command]
async fn import_invoices(app: tauri::AppHandle, paths: Vec<PathBuf>) -> Result<Vec<Value>> {
    access(app, move |store| {
        let ids = store.import_invoices(paths)?;
        ids.iter().map(|id| store.workspace_record(id)).collect()
    })
    .await
}

#[tauri::command]
async fn save_recognition(
    app: tauri::AppHandle,
    id: String,
    before: Value,
    result: Value,
) -> Result<()> {
    access(app, move |store| store.recognize(&id, before, result)).await
}

#[tauri::command]
async fn save_preference(app: tauri::AppHandle, key: String, value: Value) -> Result<()> {
    access(app, move |store| store.set_preference(&key, value)).await
}

#[tauri::command]
async fn attachment_data(app: tauri::AppHandle, id: String) -> Result<Response> {
    access(app, move |store| {
        let data: Vec<u8> = store
            .db
            .query_row("SELECT data FROM files WHERE id=?1", [id], |row| row.get(0))
            .map_err(error)?;
        Ok(Response::new(data))
    })
    .await
}

#[tauri::command]
async fn recognize_invoice_image(app: tauri::AppHandle, id: String) -> Result<Value> {
    #[cfg(target_os = "macos")]
    {
        let (name, data): (String, Vec<u8>) = access(app, move |store| {
            store
                .db
                .query_row(
                    "SELECT name,data FROM files WHERE id=?1 AND original=1",
                    [id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .map_err(error)
        })
        .await?;
        let pdf = file_formats::extension(Path::new(&name)) == "pdf";
        tauri::async_runtime::spawn_blocking(move || {
            use std::process::{Command, Stdio};

            // Vision keeps its model mapped until its process exits.
            static VISION: Mutex<()> = Mutex::new(());
            let _slot = VISION.lock().map_err(error)?;
            let executable = std::env::current_exe()
                .map_err(error)?
                .with_file_name("almanac-ocr");
            let mut worker = Command::new(executable)
                .arg(if pdf { "pdf" } else { "image" })
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .map_err(error)?;
            let sent = worker.stdin.take().expect("piped stdin").write_all(&data);
            drop(data);
            let output = worker.wait_with_output().map_err(error)?;
            if sent.is_err() || !output.status.success() {
                return Err("系统文字识别无法读取此票据".into());
            }
            serde_json::from_slice(&output.stdout).map_err(error)
        })
        .await
        .map_err(error)?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, id);
        Err("当前系统暂不支持图片文字识别".into())
    }
}

#[tauri::command]
async fn input_data(path: PathBuf, printable: bool) -> Result<Response> {
    tauri::async_runtime::spawn_blocking(move || {
        Ok(Response::new(read_file(&path, printable)?.data))
    })
    .await
    .map_err(error)?
}

fn output_file(store: &Store, output: &Path) -> Result<(tempfile::NamedTempFile, PathBuf)> {
    let parent = output
        .parent()
        .ok_or("保存路径无效")?
        .canonicalize()
        .map_err(error)?;
    let data = library::root(store);
    if parent.starts_with(data) {
        return Err("请选择 EngDesign 数据目录以外的位置".into());
    }
    Ok((
        tempfile::NamedTempFile::new_in(&parent).map_err(error)?,
        parent.join(output.file_name().ok_or("文件名无效")?),
    ))
}

#[tauri::command]
async fn export_file(app: tauri::AppHandle, request: tauri::ipc::Request<'_>) -> Result<()> {
    use base64::Engine;
    let encoded = request
        .headers()
        .get("x-almanac-output")
        .and_then(|value| value.to_str().ok())
        .ok_or("保存路径无效")?;
    let path = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(error)?;
    let output = PathBuf::from(String::from_utf8(path).map_err(error)?);
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("文件内容无效".into());
    };
    if bytes.len() > 256 * 1024 * 1024 {
        return Err("导出文件超过 256 MB".into());
    }
    let protected = request
        .headers()
        .get("x-almanac-sources")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("W10=");
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(protected)
        .map_err(error)?;
    let sources: Vec<PathBuf> = serde_json::from_slice(&decoded).map_err(error)?;
    let bytes = bytes.clone();
    access(app, move |store| {
        let (mut temp, output) = output_file(store, &output)?;
        if output.exists() {
            let existing = output.canonicalize().map_err(error)?;
            if sources
                .iter()
                .any(|source| source.canonicalize().ok().as_ref() == Some(&existing))
            {
                return Err("请选择与发票原件不同的输出路径".into());
            }
        }
        temp.write_all(&bytes).map_err(error)?;
        temp.as_file().sync_all().map_err(error)?;
        temp.persist(output).map_err(error)?;
        Ok(())
    })
    .await
}

fn open_local_folder(folder: &Path) -> Result<()> {
    let opener = if cfg!(target_os = "macos") {
        "open"
    } else if cfg!(target_os = "windows") {
        "explorer"
    } else {
        "xdg-open"
    };
    std::process::Command::new(opener)
        .arg(folder)
        .spawn()
        .map_err(|_| "无法打开本地文件夹")?;
    Ok(())
}

fn validate_external_url(raw: &str) -> Result<String> {
    let parsed = reqwest::Url::parse(raw.trim()).map_err(|_| "链接地址格式无效")?;
    if !matches!(parsed.scheme(), "http" | "https" | "mailto") {
        return Err("仅支持打开 http、https 或 mailto 链接".into());
    }
    Ok(parsed.into())
}

#[tauri::command]
async fn open_external_url(url: String) -> Result<()> {
    let target = validate_external_url(&url)?;
    launch_external(&target)
}

fn launch_external(target: &str) -> Result<()> {
    let mut command = if cfg!(target_os = "macos") {
        let mut cmd = std::process::Command::new("open");
        cmd.arg(target);
        cmd
    } else if cfg!(target_os = "windows") {
        let mut cmd = std::process::Command::new("rundll32");
        cmd.args(["url.dll,FileProtocolHandler", target]);
        cmd
    } else {
        let mut cmd = std::process::Command::new("xdg-open");
        cmd.arg(target);
        cmd
    };
    command.spawn().map_err(|_| "无法调用默认浏览器打开链接")?;
    Ok(())
}

#[tauri::command]
async fn open_data_directory(app: tauri::AppHandle) -> Result<()> {
    access(app, |store| {
        let folder = store
            .path
            .parent()
            .ok_or("数据目录无效")?
            .canonicalize()
            .map_err(error)?;
        open_local_folder(&folder)
    })
    .await
}

#[tauri::command]
async fn git_token_preview(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    remote: String,
    reveal: bool,
) -> Result<Option<String>> {
    if window.label() != "main" {
        return Err("请在主窗口查看配置".into());
    }
    access(app, move |store| {
        git_sync::token_preview(store, &remote, reveal)
    })
    .await
}

#[tauri::command]
async fn configure_git(app: tauri::AppHandle, remote: String, token: String) -> Result<()> {
    access(app, move |store| {
        git_sync::configure(store, &remote, &token)
    })
    .await
}

#[tauri::command]
async fn git_sync(app: tauri::AppHandle, restore: bool) -> Result<()> {
    static SYNC: Mutex<()> = Mutex::new(());
    tauri::async_runtime::spawn_blocking(move || {
        let _sync = SYNC.try_lock().map_err(|_| "已有同步或恢复操作正在进行")?;
        let state = app.state::<AppStore>();
        let mut job = {
            let store = state.0.lock().map_err(error)?;
            git_sync::prepare(&store, restore)?
        };
        let next = job.execute()?;
        let mut store = state.0.lock().map_err(error)?;
        job.finish(&mut store, next)?;
        if restore {
            library::refresh(&store, true)?;
        }
        Ok(())
    })
    .await
    .map_err(error)?
}

#[tauri::command]
fn system_print(window: tauri::WebviewWindow) -> Result<()> {
    window.print().map_err(error)
}

#[cfg(target_os = "windows")]
fn default_data_directory(app: &tauri::App) -> Result<PathBuf> {
    // SystemRoot is normally a logical drive path (e.g. C:\Windows).
    let system_root = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
    let executable = std::env::current_exe().map_err(error)?;
    let directory = data_location::windows_directory(&executable, &system_root)?;
    if cfg!(debug_assertions) {
        return Ok(directory.join("development"));
    }
    let old_db = app
        .path()
        .app_data_dir()
        .map_err(error)?
        .join(data_location::DATABASE_NAME);
    data_location::migrate_legacy(&old_db, &directory.join(data_location::DATABASE_NAME))?;
    Ok(directory)
}

#[cfg(target_os = "windows")]
fn show_data_location_error(message: &str) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
    let body: Vec<_> = message.encode_utf16().chain([0]).collect();
    let title: Vec<_> = "EngDesign 数据目录".encode_utf16().chain([0]).collect();
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            body.as_ptr(),
            title.as_ptr(),
            MB_OK | MB_ICONERROR,
        );
    }
}

#[tauri::command]
fn development_build() -> bool {
    cfg!(debug_assertions)
}

fn main() {
    if std::env::args_os().nth(1).as_deref()==Some(std::ffi::OsStr::new("--mcp")){
        if let Err(e)=mcp::run(){eprintln!("{e}");std::process::exit(1);}
        return;
    }
    let app = tauri::Builder::default();
    #[cfg(not(target_os = "windows"))]
    let app = app.menu(menu::chinese);
    app.on_menu_event(|app, event| {
        if event.id() == "show-about" {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
                let _ = window.emit("show-about", ());
            }
        } else if event.id() == "almanac-quit" {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.close();
            }
        }
    })
    .plugin(tauri_plugin_dialog::init())
    .plugin(
        tauri::plugin::Builder::<tauri::Wry>::new("context-menu")
            .js_init_script_on_all_frames(
                "window.addEventListener('contextmenu', event => event.preventDefault(), true);",
            )
            .build(),
    )
    .register_uri_scheme_protocol("almanac-preview", documents::serve_preview)
    .manage(documents::Preview::default())
    .setup(|app| {
        let directory = match std::env::var_os("ALMANAC_DATA_DIR") {
            Some(path) => PathBuf::from(path),
            None => {
                #[cfg(target_os = "windows")]
                {
                    default_data_directory(app).map_err(|message| {
                        show_data_location_error(&message);
                        message
                    })?
                }
                #[cfg(not(target_os = "windows"))]
                {
                    let base = app.path().app_data_dir()?;
                    if cfg!(debug_assertions) {
                        base.with_file_name("app.engdesign.development")
                    } else {
                        base
                    }
                }
            }
        };
        #[cfg(debug_assertions)]
        if let Some(window) = app.get_webview_window("main") {
            app_icon::development_icon(&window)?;
        }
        app.manage(app_icon::AppIconFile(
            directory.join("custom-app-icon.rgba"),
        ));
        let default = if std::env::var_os("ALMANAC_DATA_DIR").is_some() {
            directory.join("资料")
        } else {
            app.path()
                .document_dir()?
                .join("文档")
                .join(if cfg!(debug_assertions) {
                    "EngDesign 开发版"
                } else {
                    "EngDesign"
                })
        };
        let store = library::start(&directory, default)?;
        app.manage(library::Location(directory));
        app.manage(AppStore(Mutex::new(store)));
        Ok(())
    })
    .invoke_handler(tauri::generate_handler![
        #[cfg(target_os = "macos")]
        document_editor::editor_message,
        ai_access::ai_connection,
        inspirations::inspiration,
        library::data_folder,
        library::move_library,
        development_build,
        snapshot,
        get_record,
        work_links,
        search_workspace_records,
        documents::list_documents,
        documents::move_document_project,
        documents::document_iteration_choices,
        documents::find_iteration_document,
        image_host::configure_image_host,
        image_host::image_host_token_preview,
        image_host::test_image_host,
        image_host::upload_document_image,
        image_host::finalize_document_image,
        documents::read_document,
        documents::rename_document,
        documents::delete_document,
        documents::open_document_folder,
        documents::load_document_source,
        documents::load_document_image,
        documents::document_image,
        documents::prepare_document_prototype,
        documents::open_document_prototype,
        documents::release_document_prototype,
        documents::save_document,
        prototype_capture::capture_prototype,
        prototypes::list_prototypes,
        prototypes::save_prototype,
        prototypes::update_prototype,
        prototypes::delete_prototype,
        prototypes::open_saved_prototype,
        prototypes::preview_saved_prototype,
        prototypes::prototype_thumbnail,
        save_record,
        move_schedule,
        remove_records,
        convert_requirement,
        import_invoices,
        save_recognition,
        save_preference,
        app_icon::load_app_icon,
        app_icon::set_app_icon,
        attachment_data,
        recognize_invoice_image,
        input_data,
        export_file,
        open_data_directory,
        open_external_url,
        configure_git,
        git_token_preview,
        git_sync,
        system_print
    ])
    .run(tauri::generate_context!())
    .expect("EngDesign 无法启动");
}

#[cfg(test)]
mod tests;
