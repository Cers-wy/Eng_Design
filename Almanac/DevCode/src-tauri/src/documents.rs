use crate::{access, error, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{Read, Write},
    path::{Component, Path, PathBuf},
    sync::{Arc, LazyLock, Mutex},
};
use tauri::{http, ipc::Response, Manager};
use uuid::Uuid;

const TEXT_LIMIT: usize = 8 * 1024 * 1024;
const ASSET_LIMIT: usize = 32 * 1024 * 1024;
const PACKAGE_LIMIT: usize = 48 * 1024 * 1024;
const ASSET_PREFIX: &str = "almanac-images-";

pub fn ensure_tables(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS documents (
            id TEXT PRIMARY KEY, name TEXT NOT NULL, markdown TEXT NOT NULL,
            prototype TEXT, updated_at INTEGER NOT NULL DEFAULT (unixepoch())
        );
        CREATE INDEX IF NOT EXISTS documents_updated_idx ON documents(updated_at);
        CREATE TABLE IF NOT EXISTS document_groups (
            document TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
            project TEXT NOT NULL, iteration TEXT
        );
        CREATE INDEX IF NOT EXISTS document_groups_iteration_idx ON document_groups(project,iteration);
        CREATE TABLE IF NOT EXISTS document_assets (
            document TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
            name TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY(document,name)
        );
        CREATE TABLE IF NOT EXISTS document_image_uploads (
            document TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
            name TEXT NOT NULL, url TEXT, PRIMARY KEY(document,name)
        );
        CREATE TABLE IF NOT EXISTS document_prototype_files (
            document TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
            path TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY(document,path)
        );",
    )
    .map_err(error)?;
    // Upload metadata outlives the local blob. Migrate older libraries without
    // changing any document content or dropping queued uploads.
    let old_fk: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_foreign_key_list('document_image_uploads') WHERE [table]='document_assets')",
        [], |row| row.get(0),
    ).map_err(error)?;
    if old_fk {
        let tx = db.unchecked_transaction().map_err(error)?;
        tx.execute_batch(
            "ALTER TABLE document_image_uploads RENAME TO document_image_uploads_old;
             CREATE TABLE document_image_uploads (
                document TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                name TEXT NOT NULL, url TEXT, PRIMARY KEY(document,name)
             );
             INSERT INTO document_image_uploads SELECT document,name,url FROM document_image_uploads_old;
             DROP TABLE document_image_uploads_old;",
        ).map_err(error)?;
        tx.commit().map_err(error)?;
    }
    crate::prototypes::ensure_tables(db)
}

// Never delete an unuploaded image or one still referred to by the saved
// markdown. Changing the document and releasing its original are atomic.
pub(crate) fn release_published_assets(db: &Connection, id: &str, markdown: &str) -> Result<()> {
    db.execute(
        "DELETE FROM document_assets WHERE document=?1
         AND EXISTS(SELECT 1 FROM document_image_uploads u WHERE u.document=document_assets.document
           AND u.name=document_assets.name AND u.url IS NOT NULL AND length(u.url)>0)
         AND instr(?2,'almanac-images-' || ?1 || '/' || name)=0",
        params![id, markdown],
    ).map_err(error)?;
    Ok(())
}

#[derive(Default, Deserialize, Serialize, PartialEq)]
pub(crate) struct DocumentGroup {
    pub(crate) project: Option<String>,
    pub(crate) iteration: Option<String>,
}

impl DocumentGroup {
    pub(crate) fn read(row: &rusqlite::Row<'_>, index: usize) -> rusqlite::Result<Self> {
        Ok(Self {
            project: row.get(index)?,
            iteration: row.get(index + 1)?,
        })
    }

    fn write(&self, db: &Connection, document: &str) -> Result<()> {
        if let Some(project) = &self.project {
            db.execute(
                "INSERT INTO document_groups(document,project,iteration) VALUES (?1,?2,?3)
                 ON CONFLICT(document) DO UPDATE SET project=excluded.project,iteration=excluded.iteration",
                params![document, project, self.iteration],
            )
            .map_err(error)?;
        } else {
            db.execute("DELETE FROM document_groups WHERE document=?1", [document])
                .map_err(error)?;
        }
        Ok(())
    }
}

#[derive(Serialize)]
pub struct Summary {
    code: String,
    meeting: bool,
    folder: Option<String>,
    id: String,
    name: String,
    group: DocumentGroup,
}

#[derive(Serialize)]
pub struct Document {
    meeting: bool,
    folder: Option<String>,
    name: String,
    markdown: String,
    prototype: Option<String>,
    images: Vec<String>,
    uploads: HashMap<String, Option<String>>,
    group: DocumentGroup,
}

#[derive(Deserialize)]
pub struct Image {
    name: String,
    data: String,
    #[serde(default)]
    upload: bool,
}

#[derive(Deserialize, PartialEq)]
struct SavedDocument {
    #[serde(default)]
    meeting: bool,
    name: String,
    markdown: String,
    prototype: Option<String>,
    #[serde(default)]
    group: DocumentGroup,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    meeting_day: Option<String>,
    #[serde(default)]
    meeting: bool,
    id: Uuid,
    name: String,
    markdown: String,
    images: Vec<Image>,
    original: Option<SavedDocument>,
    group: Option<DocumentGroup>,
    // Missing means unchanged, a blank token means unlink.
    prototype_token: Option<String>,
}

pub(crate) struct Prototype {
    pub(crate) entry: String,
    pub(crate) files: HashMap<String, Vec<u8>>,
}

#[derive(Default)]
pub struct Preview(Mutex<Option<(String, Arc<Prototype>)>>);

#[derive(Serialize)]
pub struct PreviewLocation {
    token: String,
    entry: String,
}

impl Preview {
    pub(crate) fn show(&self, prototype: Prototype) -> Result<PreviewLocation> {
        let entry = prototype.entry.clone();
        let token = Uuid::new_v4().to_string();
        *self.0.lock().map_err(error)? = Some((token.clone(), Arc::new(prototype)));
        Ok(PreviewLocation { token, entry })
    }

    pub(crate) fn get(&self, token: &str) -> Result<Arc<Prototype>> {
        self.0
            .lock()
            .map_err(error)?
            .as_ref()
            .filter(|(id, _)| id == token)
            .map(|(_, item)| Arc::clone(item))
            .ok_or_else(|| "原型预览已失效，请重新打开".into())
    }

    fn release(&self, token: &str) -> Result<()> {
        let mut active = self.0.lock().map_err(error)?;
        if active.as_ref().is_some_and(|(id, _)| id == token) {
            *active = None;
        }
        Ok(())
    }
}

fn read_bounded(path: &Path, limit: usize) -> Result<Vec<u8>> {
    let file = fs::File::open(path).map_err(error)?;
    if !file.metadata().map_err(error)?.is_file() {
        return Err("请选择普通文件".into());
    }
    let mut bytes = Vec::new();
    file.take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(error)?;
    if bytes.len() > limit {
        return Err("文件大小超过限制".into());
    }
    Ok(bytes)
}

fn extension(path: &str) -> String {
    crate::file_formats::extension(Path::new(path))
}

fn image_type(name: &str) -> Option<&'static str> {
    match extension(name).as_str() {
        "png" => Some("image/png"),
        "jpeg" | "jpg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "avif" => Some("image/avif"),
        _ => None,
    }
}

fn content_type(name: &str) -> Option<&'static str> {
    match extension(name).as_str() {
        "html" | "htm" => Some("text/html; charset=utf-8"),
        "js" | "mjs" => Some("text/javascript; charset=utf-8"),
        "css" => Some("text/css; charset=utf-8"),
        "svg" => Some("image/svg+xml"),
        "ico" => Some("image/x-icon"),
        "woff" => Some("font/woff"),
        "woff2" => Some("font/woff2"),
        "ttf" => Some("font/ttf"),
        _ => image_type(name),
    }
}

fn referenced_path(base: &str, raw: &str) -> Option<String> {
    let raw = raw.trim().split(['?', '#']).next()?;
    let decoded = percent_encoding::percent_decode_str(raw)
        .decode_utf8()
        .ok()?;
    if decoded.is_empty() || decoded.contains([':', '\\', '\0']) || decoded.starts_with('/') {
        return None;
    }
    let mut components = base.split('/').collect::<Vec<_>>();
    components.pop();
    for part in decoded.split('/') {
        match part {
            "" | "." => (),
            ".." => {
                components.pop()?;
            }
            name if name.starts_with('.') => return None,
            name => components.push(name),
        }
    }
    (!components.is_empty()).then(|| components.join("/"))
}

fn inside(root: &Path, relative: &str) -> Result<PathBuf> {
    let path = Path::new(relative);
    if !path
        .components()
        .all(|item| matches!(item, Component::Normal(_)))
    {
        return Err("资源路径无效".into());
    }
    let path = root.join(path).canonicalize().map_err(error)?;
    if !path.starts_with(root) {
        return Err("资源必须位于源文件目录内".into());
    }
    Ok(path)
}

/// Resolve the exact relative name first, then its standard/managed counterpart
/// if it is absent. The original root confinement applies to both candidates.
fn inside_compatible(root: &Path, relative: &str) -> Result<PathBuf> {
    match inside(root, relative) {
        Ok(path) => Ok(path),
        Err(original) => {
            let path = Path::new(relative);
            if !path.components().all(|part| matches!(part, Component::Normal(_)))
                || !fs::symlink_metadata(root.join(path))
                    .is_err_and(|err| err.kind() == std::io::ErrorKind::NotFound)
            {
                return Err(original);
            }
            let standard = crate::file_formats::standard_name(relative);
            let alternate = if standard != relative {
                PathBuf::from(standard)
            } else {
                crate::file_formats::storage_path(path)
            };
            if alternate == path {
                return Err(original);
            }
            let alternate = alternate.to_str().ok_or("资源路径无效")?;
            inside(root, alternate).map_err(|_| original)
        }
    }
}

fn build_prototype(path: PathBuf) -> Result<Prototype> {
    static REFERENCES: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r#"(?i)(?:\b(?:src|href)\s*=\s*|\burl\(\s*|@import\s+|\bfrom\s+|\bimport\s+)[\"']?([^\"'<>\s)]+)"#).unwrap()
    });
    let entry = path
        .file_name()
        .and_then(|p| p.to_str())
        .ok_or("原型文件名无效")?
        .to_owned();
    if !matches!(extension(&entry).as_str(), "html" | "htm") {
        return Err("请选择本地 HTML 原型".into());
    }
    let root = path
        .parent()
        .ok_or("原型目录无效")?
        .canonicalize()
        .map_err(error)?;
    let mut pending = vec![entry.clone()];
    let mut files = HashMap::new();
    let mut visited = HashSet::new();
    let mut total = 0;
    while let Some(name) = pending.pop() {
        if !visited.insert(name.clone()) {
            continue;
        }
        if visited.len() > 256 {
            return Err("原型资源超过 256 个".into());
        }
        let resolved = if name == entry {
            inside(&root, &name)
        } else {
            inside_compatible(&root, &name)
        };
        let path = match resolved {
            Ok(path) => path,
            Err(_) if name != entry => continue,
            Err(err) => return Err(err),
        };
        let data = read_bounded(&path, ASSET_LIMIT.min(PACKAGE_LIMIT - total))?;
        total += data.len();
        if matches!(
            extension(&name).as_str(),
            "html" | "htm" | "css" | "js" | "mjs"
        ) {
            let text = std::str::from_utf8(&data).map_err(|_| "原型文本资源须使用 UTF-8 编码")?;
            let references = REFERENCES
                .captures_iter(text)
                .filter_map(|item| referenced_path(&name, &item[1]))
                .filter(|relative| content_type(relative).is_some());
            pending.extend(references);
        }
        files.insert(name, data);
    }
    Ok(Prototype { entry, files })
}

pub fn serve_preview(
    context: tauri::UriSchemeContext<'_, tauri::Wry>,
    request: http::Request<Vec<u8>>,
) -> http::Response<Vec<u8>> {
    let found = (|| {
        if request.method() != http::Method::GET {
            return None;
        }
        let (token, encoded) = request.uri().path().strip_prefix('/')?.split_once('/')?;
        let relative = percent_encoding::percent_decode_str(encoded)
            .decode_utf8()
            .ok()?;
        let preview = context.app_handle().state::<Preview>().get(token).ok()?;
        let mime = content_type(&relative)?;
        let data = preview.files.get(relative.as_ref())?;
        Some((mime, data.clone()))
    })();
    let builder = http::Response::builder()
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header("Referrer-Policy", "no-referrer")
        .header("Access-Control-Allow-Origin", "*")
        .header("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline' almanac-preview: http://almanac-preview.localhost; style-src 'unsafe-inline' almanac-preview: http://almanac-preview.localhost; img-src data: blob: almanac-preview: http://almanac-preview.localhost; font-src data: almanac-preview: http://almanac-preview.localhost; base-uri 'none'; form-action 'none'");
    match found {
        Some((mime, bytes)) => builder.header("Content-Type", mime).body(bytes),
        None => builder.status(404).body(Vec::new()),
    }
    .expect("static preview headers")
}

#[tauri::command]
pub async fn list_documents(
    app: tauri::AppHandle,
    offset: Option<u32>,
) -> Result<serde_json::Value> {
    access(app, move |store| {
        let offset = offset.unwrap_or_default();
        let total: i64 = store.db.query_row("SELECT count(*) FROM documents", [], |r|r.get(0)).map_err(error)?;
        let mut query = store
            .db
            .prepare(
                "SELECT d.id,d.name,g.project,g.iteration,EXISTS(SELECT 1 FROM meeting_notes WHERE document=d.id),(SELECT folder FROM project_folders WHERE project=g.project),(SELECT code FROM business_numbers WHERE entity=d.id AND prefix=CASE WHEN EXISTS(SELECT 1 FROM meeting_notes WHERE document=d.id) THEN 'ME' ELSE 'DO' END) FROM documents d
                LEFT JOIN document_groups g ON g.document=d.id
                ORDER BY d.updated_at DESC,d.rowid DESC LIMIT 20 OFFSET ?1",
            )
            .map_err(error)?;
        let rows = query
            .query_map([offset], |row| {
                Ok(Summary {
                    code: row.get::<_, Option<String>>(6)?.unwrap_or_default(),
                    id: row.get(0)?,
                    name: row.get(1)?,
                    group: DocumentGroup::read(row, 2)?,
                    meeting: row.get(4)?,folder:row.get(5)?,
                })
            })
            .map_err(error)?;
        let records = rows.collect::<rusqlite::Result<Vec<_>>>().map_err(error)?;
        if offset > 0 {
            return Ok(serde_json::json!({"records":records,"total":total}));
        }
        let mut catalog = store.db.prepare(
            "SELECT id,coalesce(payload->>'title','未命名项目'),coalesce(payload->>'enabled',1)<>0
             FROM records WHERE kind='project'"
        ).map_err(error)?;
        let projects = catalog.query_map([], |row| Ok((
            row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, bool>(2)?,
        ))).map_err(error)?.collect::<rusqlite::Result<Vec<_>>>().map_err(error)?;
        Ok(serde_json::json!({"records":records,"total":total,"projects":projects}))
    })
    .await
}

#[tauri::command]
pub async fn move_document_project(
    app: tauri::AppHandle,
    id: String,
    from: Option<String>,
    project: Option<String>,
) -> Result<DocumentGroup> {
    access(app, move |store| {
        let tx = store.db.transaction().map_err(error)?;
        let group = tx.query_row(
            "SELECT g.project,g.iteration FROM documents d LEFT JOIN document_groups g ON g.document=d.id WHERE d.id=?1",
            [&id], |row| DocumentGroup::read(row, 0),
        ).map_err(error)?;
        if group.project != from {
            return Err("文档归属已变化，请刷新后重试".into());
        }
        if group.project == project {
            return Ok(group);
        }
        if let Some(project) = &project {
            validate_project(&tx, project)?;
        }
        let group = DocumentGroup { project, iteration: None };
        group.write(&tx, &id)?;
        crate::library::folders(&tx)?;
        tx.commit().map_err(error)?;
        Ok(group)
    }).await
}

fn validate_project(db: &Connection, project: &str) -> Result<()> {
    let exists: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM records WHERE id=?1 AND kind='project' AND coalesce(json_extract(payload,'$.enabled'),1)<>0)",
        [project], |row| row.get(0),
    ).map_err(error)?;
    if exists { Ok(()) } else { Err("所选项目已停用或不存在，请重新选择".into()) }
}

#[tauri::command]
pub async fn document_iteration_choices(app: tauri::AppHandle) -> Result<Vec<DocumentGroup>> {
    access(app, |store| {
        let mut query = store.db.prepare(
            "SELECT DISTINCT project,iteration FROM document_groups WHERE iteration IS NOT NULL"
        ).map_err(error)?;
        let rows = query.query_map([], |row| DocumentGroup::read(row, 0)).map_err(error)?;
        rows.collect::<rusqlite::Result<_>>().map_err(error)
    }).await
}

#[tauri::command]
pub async fn find_iteration_document(
    app: tauri::AppHandle, project: String, version: String, legacy: Uuid,
) -> Result<(Option<String>, bool)> {
    access(app, move |store| {
        let id = store.db.query_row(
            "SELECT d.id FROM document_groups g JOIN documents d ON d.id=g.document
             WHERE g.project=?1 AND g.iteration=?2 ORDER BY d.updated_at DESC,d.rowid DESC LIMIT 1",
            params![project, version], |row| row.get::<_,String>(0),
        ).optional().map_err(error)?;
        if id.is_some() { return Ok((id, false)); }
        let legacy = legacy.to_string();
        let compatible = store.db.query_row(
            "SELECT NOT EXISTS(SELECT 1 FROM document_groups WHERE document=d.id)
                AND NOT EXISTS(SELECT 1 FROM meeting_notes WHERE document=d.id)
             FROM documents d WHERE d.id=?1", [&legacy], |row| row.get::<_,bool>(0),
        ).optional().map_err(error)?;
        Ok((compatible.filter(|value| *value).map(|_| legacy), compatible.is_some()))
    }).await
}

#[tauri::command]
pub async fn read_document(app: tauri::AppHandle, id: String) -> Result<Document> {
    access(app, move |store| {
        let (name, markdown, prototype, group, meeting, folder) = store
            .db
            .query_row(
                "SELECT d.name,d.markdown,d.prototype,g.project,g.iteration,EXISTS(SELECT 1 FROM meeting_notes WHERE document=d.id),(SELECT folder FROM project_folders WHERE project=g.project) FROM documents d
                 LEFT JOIN document_groups g ON g.document=d.id WHERE d.id=?1",
                [&id],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        DocumentGroup::read(row, 3)?, row.get(5)?, row.get(6)?,
                    ))
                },
            )
            .map_err(error)?;
        let mut query = store
            .db
            .prepare("SELECT name FROM document_assets WHERE document=?1")
            .map_err(error)?;
        let images = query
            .query_map([&id], |row| row.get(0))
            .map_err(error)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(error)?;
        let mut queued = store.db.prepare(
            "SELECT name,url FROM document_image_uploads WHERE document=?1"
        ).map_err(error)?;
        let uploads = queued.query_map([&id], |row| Ok((row.get(0)?,row.get(1)?)))
            .map_err(error)?.collect::<rusqlite::Result<HashMap<_,_>>>().map_err(error)?;
        Ok(Document {meeting, folder,
            name,
            markdown,
            prototype,
            images,
            uploads,
            group,
        })
    })
    .await
}

#[tauri::command]
pub async fn load_document_source(path: PathBuf) -> Result<String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !matches!(
            extension(&path.to_string_lossy()).as_str(),
            "md" | "markdown"
        ) {
            return Err("请选择 Markdown 文件".into());
        }
        String::from_utf8(read_bounded(&path, TEXT_LIMIT)?)
            .map_err(|_| "Markdown 文件须使用 UTF-8 编码".into())
    })
    .await
    .map_err(error)?
}

#[tauri::command]
pub async fn load_document_image(path: PathBuf, reference: String) -> Result<Response> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = path
            .parent()
            .ok_or("文档目录无效")?
            .canonicalize()
            .map_err(error)?;
        let relative = referenced_path("", &reference).ok_or("资源路径无效")?;
        if image_type(&relative).is_none() {
            return Err("图片格式暂不支持".into());
        }
        Ok(Response::new(read_bounded(
            &inside_compatible(&root, &relative)?,
            ASSET_LIMIT,
        )?))
    })
    .await
    .map_err(error)?
}

#[tauri::command]
pub async fn document_image(app: tauri::AppHandle, id: String, name: String) -> Result<Response> {
    access(app, move |store| {
        let data: Vec<u8> = store
            .db
            .query_row(
                "SELECT data FROM document_assets WHERE document=?1 AND name=?2",
                [&id, &name],
                |row| row.get(0),
            )
            .map_err(error)?;
        Ok(Response::new(data))
    })
    .await
}

#[tauri::command]
pub async fn prepare_document_prototype(
    app: tauri::AppHandle,
    path: PathBuf,
) -> Result<PreviewLocation> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Preview>().show(build_prototype(path)?)
    })
    .await
    .map_err(error)?
}

#[tauri::command]
pub fn release_document_prototype(preview: tauri::State<'_, Preview>, token: String) -> Result<()> {
    preview.release(&token)
}

#[tauri::command]
pub async fn open_document_prototype(app: tauri::AppHandle, id: String) -> Result<PreviewLocation> {
    let handle = app.clone();
    access(app, move |store| {
        let entry = store
            .db
            .query_row(
                "SELECT prototype FROM documents WHERE id=?1",
                [&id],
                |row| row.get(0),
            )
            .map_err(error)?;
        let mut query = store
            .db
            .prepare("SELECT path,data FROM document_prototype_files WHERE document=?1")
            .map_err(error)?;
        let files = query
            .query_map([&id], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(error)?
            .collect::<rusqlite::Result<HashMap<_, _>>>()
            .map_err(error)?;
        handle.state::<Preview>().show(Prototype { entry, files })
    })
    .await
}

fn image_name(name: &str) -> bool {
    let path = Path::new(name);
    path.file_stem()
        .and_then(|part| part.to_str())
        .is_some_and(|part| Uuid::parse_str(part).is_ok())
        && !name.contains(['/', '\\'])
        && image_type(name).is_some()
}

pub(crate) fn document_name(name: &str) -> Result<&str> {
    let name = name.trim();
    if name.is_empty()
        || name.chars().count() > 240
        || name.chars().any(char::is_control)
        || name.contains(['/', '\\'])
    {
        return Err("文档名称无效或超出限制".into());
    }
    Ok(name)
}

fn rename_saved_document(db: &Connection, id: &str, name: &str) -> Result<String> {
    let name = document_name(name)?;
    let updated = db
        .execute(
            "UPDATE documents SET name=?2 WHERE id=?1",
            params![id, name],
        )
        .map_err(error)?;
    if updated != 1 {
        return Err("文档已不存在".into());
    }
    Ok(name.to_owned())
}

fn remove_saved_document(db: &Connection, id: &str) -> Result<()> {
    let updated = db
        .execute("DELETE FROM documents WHERE id=?1", [id])
        .map_err(error)?;
    if updated != 1 {
        return Err("文档已不存在".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn rename_document(app: tauri::AppHandle, id: Uuid, name: String) -> Result<String> {
    access(app, move |store| {
        rename_saved_document(&store.db, &id.to_string(), &name)
    })
    .await
}

#[tauri::command]
pub async fn delete_document(app: tauri::AppHandle, id: Uuid) -> Result<()> {
    access(app, move |store| {
        remove_saved_document(&store.db, &id.to_string())
    })
    .await
}

pub(crate) fn markdown_copy_name(title: &str) -> String {
    let title = crate::file_formats::standard_name(title);
    let title = title.as_str();
    let extension = extension(title);
    let (stem, suffix) = if matches!(extension.as_str(), "md" | "markdown") {
        let (stem, suffix) = title.rsplit_once('.').expect("known extension");
        (stem, suffix)
    } else {
        (title, "md")
    };
    let mut safe = String::new();
    for ch in stem.chars() {
        if safe.len() + ch.len_utf8() > 80 {
            break;
        }
        safe.push(if ch.is_control() || "<>:\"/\\|?*".contains(ch) {
            '_'
        } else {
            ch
        });
    }
    let trimmed = safe.trim_matches(|c: char| c == '.' || c.is_whitespace());
    if trimmed.is_empty() {
        return format!("文档.{suffix}");
    }
    let base = trimmed
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    if matches!(
        base.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || base
        .strip_prefix("COM")
        .or_else(|| base.strip_prefix("LPT"))
        .is_some_and(|n| {
            matches!(
                n,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    {
        return format!("文档-{trimmed}.{suffix}");
    }
    format!("{trimmed}.{suffix}")
}

pub(crate) fn write_markdown_copy(db: &Connection, id: &str, directory: &Path) -> Result<()> {
    let (title, mut markdown): (String, String) = db
        .query_row(
            "SELECT name,markdown FROM documents WHERE id=?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(error)?
        .ok_or("文档已不存在")?;
    let asset_name = format!("{ASSET_PREFIX}{id}");
    let asset_dir = directory.join(&asset_name);
    let mut query = db
        .prepare("SELECT name, data FROM document_assets WHERE document=?1")
        .map_err(error)?;
    let mut rows = query.query([id]).map_err(error)?;
    let mut created = false;
    while let Some(row) = rows.next().map_err(error)? {
        let name: String = row.get(0).map_err(error)?;
        if !image_name(&name) {
            continue;
        }
        // Markdown images normally already use their standard extension.
        // Accept legacy prefixed image names too, without changing the saved document.
        let standard = crate::file_formats::standard_name(&name);
        let source = format!("{asset_name}/{name}");
        let destination = format!("{asset_name}/{standard}");
        if !markdown.contains(&source) && !markdown.contains(&destination) {
            continue;
        }
        if source != destination {
            // Rewrite only a local Markdown/HTML destination, not a remote URL.
            let pattern = regex::Regex::new(&format!(
                r#"(?im)((?:!?\[(?:\\.|[^\]\\\n])*\]\(\s*<?|^ {{0,3}}\[[^\]\n]+\]:\s*<?|<img\b[^>]*?\bsrc\s*=\s*["'])){}([>\s)"'])"#,
                regex::escape(&source)
            )).map_err(error)?;
            markdown = pattern.replace_all(&markdown, |captures: &regex::Captures<'_>| {
                format!("{}{destination}{}", &captures[1], &captures[2])
            }).into_owned();
        }
        if !created {
            fs::create_dir(&asset_dir).map_err(error)?;
            created = true;
        }
        fs::File::create_new(asset_dir.join(standard))
            .map_err(error)?
            .write_all(row.get_ref(1).map_err(error)?.as_blob().map_err(error)?)
            .map_err(error)?;
    }
    fs::File::create_new(directory.join(markdown_copy_name(&title)))
        .map_err(error)?
        .write_all(markdown.as_bytes())
        .map_err(error)?;
    Ok(())
}

// Each explicit export is a new, isolated snapshot. A failed export is cleaned
// up automatically and no existing export or managed library file is overwritten.
fn create_markdown_copy(db: &Connection, id: &str) -> Result<tempfile::TempDir> {
    let folder = tempfile::Builder::new()
        .prefix("EngDesign-Markdown-")
        .tempdir()
        .map_err(error)?;
    write_markdown_copy(db, id, folder.path())?;
    Ok(folder)
}

#[tauri::command]
pub async fn open_document_folder(app: tauri::AppHandle, id: Uuid) -> Result<()> {
    let folder = access(app, move |store| create_markdown_copy(&store.db, &id.to_string())).await?;
    crate::open_local_folder(folder.path())?;
    // Finder/Explorer and the user must be able to access the copy after this call.
    // The system temporary directory may be cleaned by the OS; copy it to keep it.
    let _ = folder.keep();
    Ok(())
}

fn meeting_name(db: &Connection, day: &str) -> Result<String> {
    let date = chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d").map_err(error)?;
    let prefix = format!("{date} 会议纪要");
    let mut stmt = db
        .prepare("SELECT name FROM documents JOIN meeting_notes ON document=id WHERE name LIKE ?1")
        .map_err(error)?;
    let names = stmt
        .query_map([format!("{prefix}%")], |row| row.get::<_, String>(0))
        .map_err(error)?;
    let mut last = 0;
    for name in names {
        let name = name.map_err(error)?;
        let suffix = name
            .trim_end_matches(".md")
            .strip_prefix(&prefix)
            .unwrap_or("");
        if suffix.len() >= 3 {
            last = last.max(suffix.parse::<u32>().unwrap_or(0));
        }
    }
    Ok(format!(
        "{prefix}{:03}.md",
        last.checked_add(1).ok_or("流水号超出范围")?
    ))
}

#[tauri::command]
pub async fn save_document(app: tauri::AppHandle, draft: Draft) -> Result<String> {
    let prototype = match draft.prototype_token.as_deref() {
        None | Some("") => None,
        Some(token) => Some(app.state::<Preview>().get(token)?),
    };
    access(app, move |store| {
        persist_document(&mut store.db, draft, prototype)
    })
    .await
}

fn persist_document(
    db: &mut Connection,
    draft: Draft,
    prototype: Option<Arc<Prototype>>,
) -> Result<String> {
    let tx = db.transaction().map_err(error)?;
    let name = persist_in(&tx, draft, prototype)?;
    tx.commit().map_err(error)?;
    Ok(name)
}

pub(crate) fn persist_in(
    tx: &Connection,
    mut draft: Draft,
    prototype: Option<Arc<Prototype>>,
) -> Result<String> {
    let id = draft.id.to_string();
    if draft.markdown.len() > TEXT_LIMIT {
        return Err("文档内容超出大小限制".into());
    }
    let name = match draft.meeting_day.as_deref() {
        Some(day) if draft.meeting && draft.original.is_none() => meeting_name(&tx, day)?,
        _ => document_name(&draft.name)?.to_owned(),
    };
    let current = tx.query_row(
            "SELECT d.name,d.markdown,d.prototype,g.project,g.iteration,EXISTS(SELECT 1 FROM meeting_notes WHERE document=d.id) FROM documents d
             LEFT JOIN document_groups g ON g.document=d.id WHERE d.id=?1",
            [&id],
            |row| Ok(SavedDocument {
                meeting: row.get(5)?, name: row.get(0)?, markdown: row.get(1)?, prototype: row.get(2)?,
                group: DocumentGroup::read(row, 3)?,
            }),
        ).optional().map_err(error)?;
    if current != draft.original {
        return Err(
            "该文档已被其他操作修改或移除。当前更改已保留，请先复制需要保留的内容。".into(),
        );
    }
    if draft.meeting && current.as_ref().is_none_or(|previous| !previous.meeting) {
        if prototype.is_some() {
            return Err("会议纪要转换时无法关联原型".into());
        }
        if let Some(group) = &mut draft.group {
            group.iteration = None;
        }
    }
    tx.execute(
            "INSERT INTO documents (id,name,markdown) VALUES (?1,?2,?3)
            ON CONFLICT(id) DO UPDATE SET name=excluded.name,markdown=excluded.markdown,updated_at=unixepoch()",
            params![id, name, draft.markdown],
        ).map_err(error)?;
    if draft.meeting {
        tx.execute("INSERT OR IGNORE INTO meeting_notes VALUES(?1)", [&id])
            .map_err(error)?;
    } else {
        tx.execute("DELETE FROM meeting_notes WHERE document=?1", [&id])
            .map_err(error)?;
    }
    if let Some(mut group) = draft.group {
        group.iteration = group
            .iteration
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty());
        if let Some(project) = &group.project {
            let previous = current
                .as_ref()
                .and_then(|item| item.group.project.as_ref());
            if previous != Some(project) {
                validate_project(tx, project)?;
            }
        } else if group.iteration.is_some() {
            return Err("请先选择项目，再填写迭代".into());
        }
        if group
            .iteration
            .as_ref()
            .is_some_and(|value| value.chars().count() > 50 || value.contains(['\r', '\n']))
        {
            return Err("迭代名称不能超过 50 个字符".into());
        }
        if current.as_ref().map(|item| &item.group) != Some(&group) {
            group.write(&tx, &id)?;
            crate::library::folders(&tx)?;
        }
    }
    if draft.prototype_token.is_some() {
        tx.execute(
            "DELETE FROM document_prototype_files WHERE document=?1",
            [&id],
        )
        .map_err(error)?;
        tx.execute(
            "UPDATE documents SET prototype=?2 WHERE id=?1",
            params![id, prototype.as_ref().map(|item| &item.entry)],
        )
        .map_err(error)?;
        if let Some(prototype) = prototype {
            for (path, data) in &prototype.files {
                tx.execute(
                    "INSERT INTO document_prototype_files VALUES (?1,?2,?3)",
                    params![id, path, data],
                )
                .map_err(error)?;
            }
        }
    }
    let mut total = 0;
    for image in draft.images {
        if !image_name(&image.name) || image.data.len() > ASSET_LIMIT.div_ceil(3) * 4 {
            return Err("文档图片无效或超过大小限制".into());
        }
        let data = STANDARD.decode(image.data).map_err(error)?;
        total += data.len();
        if data.len() > ASSET_LIMIT || total > PACKAGE_LIMIT {
            return Err("文档图片超过大小限制".into());
        }
        tx.execute(
            "INSERT INTO document_assets VALUES (?1,?2,?3)
                ON CONFLICT(document,name) DO NOTHING",
            params![id, image.name, data],
        )
        .map_err(error)?;
        if image.upload && draft.markdown.contains(&format!("almanac-images-{id}/{}", image.name)) {
            tx.execute("INSERT OR IGNORE INTO document_image_uploads (document,name) VALUES (?1,?2)",
                params![id, image.name]).map_err(error)?;
        }
    }
    // Keep the URL mapping for undo/reopen and any in-flight request even if
    // the user temporarily removes the reference. Unreferenced pending jobs
    // are not uploaded by the workspace.
    release_published_assets(tx, &id, &draft.markdown)?;
    Ok(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn imports_markdown_alias_as_utf8_with_standard_copy_name() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("说明.engmd");
        fs::write(&path, "# 正文").unwrap();
        assert_eq!(tauri::async_runtime::block_on(load_document_source(path.clone())).unwrap(), "# 正文");
        assert_eq!(markdown_copy_name("说明.engmd"), "说明.md");
        fs::write(&path, [0xff]).unwrap();
        assert!(tauri::async_runtime::block_on(load_document_source(path)).is_err());
    }

    #[test]
    fn managed_resource_lookup_prefers_exact_names_and_stays_inside_root() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("root");
        fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        fs::write(root.join("pic.png"), b"standard").unwrap();
        fs::write(root.join("pic.engpng"), b"managed").unwrap();
        assert_eq!(fs::read(inside_compatible(&root, "pic.png").unwrap()).unwrap(), b"standard");
        assert_eq!(fs::read(inside_compatible(&root, "pic.engpng").unwrap()).unwrap(), b"managed");
        fs::remove_file(root.join("pic.engpng")).unwrap();
        assert_eq!(fs::read(inside_compatible(&root, "pic.engpng").unwrap()).unwrap(), b"standard");
        fs::write(dir.path().join("outside.engpng"), b"outside").unwrap();
        assert!(inside_compatible(&root, "../outside.png").is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.path().join("outside.engpng"), root.join("linked.engpng")).unwrap();
            assert!(inside_compatible(&root, "linked.png").is_err());
        }
    }

    #[test]
    fn managed_markdown_reimports_images_with_standard_references() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("说明.engmd");
        fs::write(&path, "# 说明\n![](assets/pic.png)").unwrap();
        fs::create_dir(dir.path().join("assets")).unwrap();
        fs::write(dir.path().join("assets/pic.engpng"), b"\x89PNG\r\n\x1a\nfixture").unwrap();
        assert!(tauri::async_runtime::block_on(
            load_document_image(path, "assets/pic.png".into())
        ).is_ok(), "专用格式的 Markdown 重导入必须恢复引用的专用图片");
    }

    #[test]
    fn managed_html_reimports_referenced_styles_and_scripts() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("index.enghtml");
        fs::write(&path, "<link rel='stylesheet' href='style.css'><script src='script.js'></script>").unwrap();
        fs::write(dir.path().join("style.engcss"), "body { color: red }").unwrap();
        fs::write(dir.path().join("script.engjs"), "console.log('fixture')").unwrap();
        let preview = build_prototype(path).unwrap();
        assert_eq!(preview.files.get("style.css").map(Vec::as_slice), Some(b"body { color: red }".as_slice()));
        assert_eq!(preview.files.get("script.js").map(Vec::as_slice), Some(b"console.log('fixture')".as_slice()));
    }

    #[test]
    fn html_alias_uses_existing_preview_resource_types() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("index.enghtml");
        fs::write(&path, "<link rel='stylesheet' href='style.css'>").unwrap();
        fs::write(dir.path().join("style.css"), "body { color: red }").unwrap();
        let preview = build_prototype(path).unwrap();
        assert_eq!(preview.entry, "index.enghtml");
        assert!(preview.files.contains_key("style.css"));
        assert_eq!(content_type(&preview.entry), Some("text/html; charset=utf-8"));
    }

    #[test]
    fn pasted_image_job_survives_reopen_with_only_the_referenced_asset() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("test.sqlite");
        let id = Uuid::new_v4();
        let name = format!("{}.png", Uuid::new_v4());
        let ignored = format!("{}.png", Uuid::new_v4());
        let markdown = format!("![](almanac-images-{id}/{name})");
        let mut store = crate::store::Store::open(path.clone()).unwrap();
        let draft = serde_json::from_value(serde_json::json!({
            "id": id, "name": "示例.md", "markdown": markdown,
            "images": [
                {"name": name, "data":"iVBORw0KGgo=", "upload":true},
                {"name": ignored, "data":"iVBORw0KGgo=", "upload":true}
            ],
        })).unwrap();
        persist_document(&mut store.db, draft, None).unwrap();
        drop(store);
        let store = crate::store::Store::open(path).unwrap();
        let queued: (String, Option<String>, Vec<u8>) = store.db.query_row(
            "SELECT u.name,u.url,a.data FROM document_image_uploads u
             JOIN document_assets a ON a.document=u.document AND a.name=u.name",
            [], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        ).unwrap();
        assert_eq!(queued, (name, None, vec![137,80,78,71,13,10,26,10]));
        let count: u32 = store.db.query_row("SELECT count(*) FROM document_image_uploads", [], |row| row.get(0)).unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn saving_remote_reference_removes_only_the_published_blob_and_mirror() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("数据库/业务数据.sqlite");
        let mut store = crate::store::Store::open(path.clone()).unwrap();
        let id = Uuid::new_v4();
        let name = format!("{}.png", Uuid::new_v4());
        let pending = format!("{}.png", Uuid::new_v4());
        let local = format!("almanac-images-{id}/{name}");
        let pending_ref = format!("almanac-images-{id}/{pending}");
        let markdown = format!("![已上传]({local})\n![待上传]({pending_ref})");
        persist_document(&mut store.db, serde_json::from_value(serde_json::json!({
            "id":id,"name":"图片测试.md","markdown":markdown,
            "images":[{"name":name,"data":"AQID","upload":true},{"name":pending,"data":"BAUG","upload":true}]
        })).unwrap(), None).unwrap();
        let remote = "https://raw.githubusercontent.com/team/pictures/main/one.png";
        store.db.execute("UPDATE document_image_uploads SET url=?1 WHERE document=?2 AND name=?3",
            params![remote,id.to_string(),name]).unwrap();
        crate::library::refresh(&store, true).unwrap();
        let files = || -> serde_json::Value {
            serde_json::from_slice(&std::fs::read(temp.path().join(crate::library::INDEX)).unwrap()).unwrap()
        };
        let digest = crate::library::digest(&[1,2,3]);
        assert!(files().as_object().unwrap().values().any(|v| v.as_str()==Some(digest.as_str())));
        let draft = |value: &str| serde_json::from_value(serde_json::json!({
            "id":id,"name":"图片测试.md","markdown":value,"images":[],
            "original":{"name":"图片测试.md","markdown":markdown,"prototype":null,"meeting":false,"group":{}}
        })).unwrap();
        // A failed save or a still-local reference cannot release the blob.
        let incorrect = serde_json::from_value(serde_json::json!({
            "id":id,"name":"图片测试.md","markdown":"错误","images":[]
        })).unwrap();
        assert!(persist_document(&mut store.db, incorrect, None).is_err());
        let count = |store: &crate::store::Store| store.db.query_row(
            "SELECT count(*) FROM document_assets WHERE document=?1", [id.to_string()], |r| r.get::<_,u32>(0)
        ).unwrap();
        assert_eq!(count(&store),2);
        let updated = markdown.replace(&local,remote);
        persist_document(&mut store.db, draft(&updated), None).unwrap();
        crate::library::refresh(&store, false).unwrap();
        assert_eq!(count(&store),1);
        assert!(!files().as_object().unwrap().values().any(|v| v.as_str()==Some(digest.as_str())));
        let pending_digest=crate::library::digest(&[4,5,6]);
        assert!(files().as_object().unwrap().values().any(|v| v.as_str()==Some(pending_digest.as_str())));
        assert_eq!(store.db.query_row("SELECT url FROM document_image_uploads WHERE document=?1 AND name=?2",
            params![id.to_string(),name], |r| r.get::<_,String>(0)).unwrap(),remote);
        drop(store);
        let store = crate::store::Store::open(path).unwrap();
        assert_eq!(count(&store),1);
        crate::library::verify(&store.db).unwrap();
    }

    #[test]
    fn old_image_upload_schema_migrates_without_losing_pending_images() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("test.sqlite");
        let store = crate::store::Store::open(path.clone()).unwrap();
        store.db.execute_batch(
            "DROP TABLE document_image_uploads;
             CREATE TABLE document_image_uploads(document TEXT NOT NULL,name TEXT NOT NULL,url TEXT,
                PRIMARY KEY(document,name),FOREIGN KEY(document,name) REFERENCES document_assets(document,name) ON DELETE CASCADE);
             INSERT INTO documents(id,name,markdown) VALUES('doc','test.md','test');
             INSERT INTO document_assets VALUES('doc','p.png',x'0102');
             INSERT INTO document_image_uploads VALUES('doc','p.png',NULL);"
        ).unwrap();
        drop(store);
        let store = crate::store::Store::open(path).unwrap();
        let fk: String = store.db.query_row("SELECT [table] FROM pragma_foreign_key_list('document_image_uploads')",[],|r|r.get(0)).unwrap();
        assert_eq!(fk,"documents");
        assert_eq!(store.db.query_row("SELECT count(*) FROM document_image_uploads WHERE url IS NULL",[],|r|r.get::<_,u32>(0)).unwrap(),1);
        assert_eq!(store.db.query_row("SELECT data FROM document_assets",[],|r|r.get::<_,Vec<u8>>(0)).unwrap(),vec![1,2]);
        crate::library::verify(&store.db).unwrap();
    }

    #[test]
    fn meeting_sequences_and_conversion_move_copies_atomically() {
        use serde_json::json;
        let temp = tempfile::tempdir().unwrap();
        let mut store = crate::store::Store::open(temp.path().join("db/test.sqlite")).unwrap();
        let id = Uuid::new_v4();
        let mut draft = json!({"id":id,"name":"会议纪要.md","meeting":true,"meetingDay":"2026-12-15","markdown":"# 记录","images":[]});
        let save = |db: &mut Connection, value: &serde_json::Value| {
            persist_document(db, serde_json::from_value(value.clone()).unwrap(), None)
        };
        let name = save(&mut store.db, &draft).unwrap();
        assert_eq!(name, "2026-12-15 会议纪要001.md");
        let mut other = draft.clone();
        other["id"] = json!(Uuid::new_v4());
        assert_eq!(
            save(&mut store.db, &other).unwrap(),
            "2026-12-15 会议纪要002.md"
        );
        assert_eq!(
            meeting_name(&store.db, "2026-12-16").unwrap(),
            "2026-12-16 会议纪要001.md"
        );
        crate::library::refresh(&store, false).unwrap();
        let copy = temp.path().join("文档/会议纪要").join(&name);
        assert_eq!(fs::read_to_string(&copy).unwrap(), "# 记录");
        store
            .db
            .execute(
                "INSERT INTO records(id,kind,payload) VALUES('p','project',?1)",
                [json!({"title":"合同","enabled":false}).to_string()],
            )
            .unwrap();
        draft["original"] = json!({"meeting":true,"name":name,"markdown":"# 记录"});
        draft["name"] = json!(name);
        draft["meeting"] = json!(false);
        draft["group"] = json!({"project":"p","iteration":"V1"});
        assert!(save(&mut store.db, &draft).is_err());
        store
            .db
            .execute(
                "UPDATE records SET payload=json_set(payload,'$.enabled',1) WHERE id='p'",
                [],
            )
            .unwrap();
        draft["meeting"] = json!(true);
        draft["group"] = json!({"project":"p"});
        save(&mut store.db, &draft).unwrap();
        crate::library::refresh(&store, false).unwrap();
        let grouped = temp.path().join("文档/会议纪要/合同").join(&name);
        assert!(!copy.exists());
        assert_eq!(fs::read_to_string(&grouped).unwrap(), "# 记录");
        draft["original"]["group"] = draft["group"].clone();
        draft["meeting"] = json!(false);
        draft["group"] = json!({"project":"p","iteration":"V1"});
        save(&mut store.db, &draft).unwrap();
        assert!(save(&mut store.db, &draft).is_err());
        crate::library::refresh(&store, false).unwrap();
        let prd = temp.path().join("文档/PRD/合同").join(&name);
        assert!(!copy.exists() && prd.exists());
        store
            .db
            .execute(
                "UPDATE documents SET prototype='a.html' WHERE id=?1",
                [id.to_string()],
            )
            .unwrap();
        store
            .db
            .execute(
                "INSERT INTO document_prototype_files VALUES(?1,'a.html',x'01')",
                [id.to_string()],
            )
            .unwrap();
        draft["original"] =
            json!({"name":name,"markdown":"# 记录","group":draft["group"],"prototype":"a.html"});
        draft["meeting"] = json!(true);
        // A drop onto Meetings preserves the project and archived assets.
        save(&mut store.db, &draft).unwrap();
        crate::library::refresh(&store, false).unwrap();
        assert!(grouped.exists() && !prd.exists());
        assert!(store
            .db
            .query_row(
                "SELECT project='p' AND iteration IS NULL FROM document_groups WHERE document=?1",
                [id.to_string()],
                |row| row.get::<_, bool>(0)
            )
            .unwrap());
        assert_eq!(
            store
                .db
                .query_row(
                    "SELECT data FROM document_prototype_files WHERE document=?1",
                    [id.to_string()],
                    |row| row.get::<_, Vec<u8>>(0)
                )
                .unwrap(),
            vec![1]
        );
        draft["original"]["meeting"] = json!(true);
        draft["original"]["group"] = json!({"project":"p"});
        draft["meeting"] = json!(false);
        save(&mut store.db, &draft).unwrap();
        draft["original"] =
            json!({"name":name,"markdown":"# 记录","group":draft["group"],"prototype":"a.html"});
        draft["meeting"] = json!(true);
        draft["group"] = json!({});
        draft["prototypeToken"] = json!("");
        save(&mut store.db, &draft).unwrap();
        crate::library::refresh(&store, false).unwrap();
        assert!(copy.exists() && !prd.exists());
        for table in ["document_groups", "document_prototype_files"] {
            assert_eq!(
                store
                    .db
                    .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r
                        .get::<_, i64>(0))
                    .unwrap(),
                0
            );
        }
    }

    #[test]
    fn an_old_preview_release_cannot_clear_the_new_prototype() {
        let preview = Preview::default();
        let show = || {
            preview
                .show(Prototype {
                    entry: "index.html".into(),
                    files: HashMap::from([("index.html".into(), vec![1, 2, 3])]),
                })
                .unwrap()
        };
        let old = show();
        let current = show();
        let bytes = Arc::downgrade(&preview.get(&current.token).unwrap());
        preview.release(&old.token).unwrap();
        assert!(bytes.upgrade().is_some());
        preview.release(&current.token).unwrap();
        assert!(bytes.upgrade().is_none());
    }

    #[test]
    fn right_click_rename_preserves_content_and_delete_cascades_only_target() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("PRAGMA foreign_keys=ON").unwrap();
        ensure_tables(&db).unwrap();
        db.execute_batch(
            "INSERT INTO documents(id,name,markdown,prototype,updated_at)
                 VALUES ('target','原文.md','# 正文','index.html',123),('untouched','另一份.md','# 另一份',NULL,456);
             INSERT INTO document_groups(document,project,iteration) VALUES ('target','project','2');
             INSERT INTO document_assets(document,name,data) VALUES ('target','pic.png',x'0001');
             INSERT INTO document_prototype_files(document,path,data) VALUES ('target','index.html',x'02');"
        ).unwrap();
        assert!(rename_saved_document(&db, "target", "../outside.md").is_err());
        assert!(rename_saved_document(&db, "missing", "名称.md").is_err());
        assert_eq!(
            rename_saved_document(&db, "target", "  改名.md  ").unwrap(),
            "改名.md"
        );
        let stored: (String, String, String, u32) = db
            .query_row(
                "SELECT name,markdown,prototype,updated_at FROM documents WHERE id='target'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!(
            stored,
            ("改名.md".into(), "# 正文".into(), "index.html".into(), 123)
        );
        for table in [
            "document_groups",
            "document_assets",
            "document_prototype_files",
        ] {
            assert_eq!(
                db.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r
                    .get::<_, u32>(0))
                    .unwrap(),
                1
            );
        }
        remove_saved_document(&db, "target").unwrap();
        assert!(remove_saved_document(&db, "target").is_err());
        for table in [
            "document_groups",
            "document_assets",
            "document_prototype_files",
        ] {
            assert_eq!(
                db.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r
                    .get::<_, u32>(0))
                    .unwrap(),
                0
            );
        }
        assert_eq!(
            db.query_row("SELECT id FROM documents", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "untouched"
        );
    }

    #[test]
    fn saved_copy_contains_only_saved_markdown_and_referenced_assets() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("PRAGMA foreign_keys=ON").unwrap();
        ensure_tables(&db).unwrap();
        let id = Uuid::new_v4().to_string();
        let image = format!("{}.png", Uuid::new_v4());
        let unused = format!("{}.png", Uuid::new_v4());
        let assets = format!("{ASSET_PREFIX}{id}");
        let markdown = format!("# 原文\n\n![示意]({assets}/{image})");
        db.execute(
            "INSERT INTO documents(id,name,markdown) VALUES (?1,?2,?3)",
            params![id, "CON.md", markdown],
        )
        .unwrap();
        for name in [&image, &unused] {
            db.execute(
                "INSERT INTO document_assets(document,name,data) VALUES (?1,?2,x'010203')",
                params![id, name],
            )
            .unwrap();
        }
        let folder = tempfile::tempdir().unwrap();
        write_markdown_copy(&db, &id, folder.path()).unwrap();
        assert_eq!(
            fs::read_to_string(folder.path().join("文档-CON.md")).unwrap(),
            markdown
        );
        assert_eq!(
            fs::read(folder.path().join(&assets).join(&image)).unwrap(),
            [1, 2, 3]
        );
        assert!(!folder.path().join(&assets).join(&unused).exists());
        assert!(
            write_markdown_copy(&db, &id, folder.path()).is_err(),
            "copy must never overwrite existing paths"
        );
        assert_eq!(markdown_copy_name("报告?草稿"), "报告_草稿.md");
    }

    #[test]
    fn standard_export_preserves_remote_images_and_normalizes_legacy_local_images() {
        let db = Connection::open_in_memory().unwrap();
        ensure_tables(&db).unwrap();
        let id = Uuid::new_v4().to_string();
        let old = format!("{}.engpng", Uuid::new_v4());
        let standard = crate::file_formats::standard_name(&old);
        let local = format!("{ASSET_PREFIX}{id}/{old}");
        let new_local = format!("{ASSET_PREFIX}{id}/{standard}");
        let remote = format!("https://example.invalid/{local}");
        let markdown = format!(
            "# 标准导出\n![本地]({local} \"标题\")\n![引用][pic]\n[pic]: <{local}>\n<img src=\"{local}\">\n![远程]({remote})\n![远程2](https://example.invalid/a.png)"
        );
        db.execute(
            "INSERT INTO documents(id,name,markdown) VALUES (?1,?2,?3)",
            params![id, "测试.engmd", markdown],
        ).unwrap();
        db.execute(
            "INSERT INTO document_assets(document,name,data) VALUES (?1,?2,x'89504e470d0a1a0a')",
            params![id, old],
        ).unwrap();

        let folder = create_markdown_copy(&db, &id).unwrap();
        let expected = format!(
            "# 标准导出\n![本地]({new_local} \"标题\")\n![引用][pic]\n[pic]: <{new_local}>\n<img src=\"{new_local}\">\n![远程]({remote})\n![远程2](https://example.invalid/a.png)"
        );
        assert_eq!(fs::read_to_string(folder.path().join("测试.md")).unwrap(), expected);
        assert_eq!(fs::read(folder.path().join(&new_local)).unwrap(), b"\x89PNG\r\n\x1a\n");
        assert!(!folder.path().join(&local).exists());
        assert_eq!(db.query_row("SELECT markdown FROM documents WHERE id=?1", [&id],
            |row| row.get::<_, String>(0)).unwrap(), markdown);
    }

    #[test]
    fn repeated_exports_are_independent_saved_snapshots_without_unused_images() {
        let db = Connection::open_in_memory().unwrap();
        ensure_tables(&db).unwrap();
        let id = Uuid::new_v4().to_string();
        let remote = "# 版本一\n![远程](https://example.invalid/picture.png)";
        db.execute("INSERT INTO documents(id,name,markdown) VALUES (?1,?2,?3)",
            params![id, "报告.engmd", remote]).unwrap();
        let unused = format!("{}.png", Uuid::new_v4());
        db.execute("INSERT INTO document_assets(document,name,data) VALUES (?1,?2,x'0102')",
            params![id, unused]).unwrap();

        let first = create_markdown_copy(&db, &id).unwrap();
        assert_eq!(fs::read_dir(first.path()).unwrap().count(), 1);
        assert_eq!(fs::read_to_string(first.path().join("报告.md")).unwrap(), remote);
        fs::write(first.path().join("报告.md"), "用户修改的副本").unwrap();

        db.execute("UPDATE documents SET markdown=?2 WHERE id=?1", params![id, "# 版本二"]).unwrap();
        let second = create_markdown_copy(&db, &id).unwrap();
        assert_ne!(first.path(), second.path());
        assert_eq!(fs::read_to_string(first.path().join("报告.md")).unwrap(), "用户修改的副本");
        assert_eq!(fs::read_to_string(second.path().join("报告.md")).unwrap(), "# 版本二");
        assert_eq!(fs::read_dir(second.path()).unwrap().count(), 1);
        assert!(create_markdown_copy(&db, &Uuid::new_v4().to_string()).is_err());
    }

    #[test]
    fn prototype_copies_declared_local_resources_without_parent_paths() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().join("prototype");
        fs::create_dir_all(root.join("assets")).unwrap();
        fs::write(folder.path().join("outside.js"), "outside").unwrap();
        fs::write(root.join("unused.js"), "unreferenced").unwrap();
        fs::write(
            root.join("assets/ui.css"),
            "body { background: url(bg.png) }",
        )
        .unwrap();
        fs::write(root.join("assets/bg.png"), [1, 2, 3]).unwrap();
        fs::write(
            root.join("index.html"),
            r#"<link href="assets/ui.css"><script src="../outside.js"></script>"#,
        )
        .unwrap();

        let prototype = build_prototype(root.join("index.html")).unwrap();
        let files = prototype
            .files
            .keys()
            .map(String::as_str)
            .collect::<HashSet<_>>();
        assert_eq!(
            files,
            HashSet::from(["index.html", "assets/ui.css", "assets/bg.png"])
        );
        assert!(referenced_path("", "%2e%2e/outside.js").is_none());
    }

    #[test]
    fn legacy_documents_gain_optional_groups_and_can_be_moved_or_ungrouped() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "PRAGMA foreign_keys=ON;
             CREATE TABLE documents (
                 id TEXT PRIMARY KEY, name TEXT NOT NULL, markdown TEXT NOT NULL,
                 prototype TEXT, updated_at INTEGER NOT NULL DEFAULT (unixepoch())
             );
             INSERT INTO documents(id,name,markdown) VALUES ('example','原文.md','# 原文');",
        )
        .unwrap();
        ensure_tables(&db).unwrap();
        let read = || {
            db.query_row(
            "SELECT g.project,g.iteration FROM documents d LEFT JOIN document_groups g ON d.id=g.document
             WHERE d.id='example'", [], |row| DocumentGroup::read(row, 0),
        ).unwrap()
        };
        assert!(read() == DocumentGroup::default());

        let group = DocumentGroup {
            project: Some("project".into()),
            iteration: Some("迭代 2".into()),
        };
        group.write(&db, "example").unwrap();
        ensure_tables(&db).unwrap();
        assert!(read() == group);
        DocumentGroup::default().write(&db, "example").unwrap();
        assert!(read() == DocumentGroup::default());
        let markdown: String = db
            .query_row(
                "SELECT markdown FROM documents WHERE id='example'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(markdown, "# 原文");
    }
}
