use crate::{
    access,
    documents::{document_name, DocumentGroup, Preview, PreviewLocation, Prototype},
    error, launch_external, Result,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::{
    fs,
    io::Write,
    path::{Component, Path, PathBuf},
};
use tauri::{ipc::Response, Manager};
use uuid::Uuid;

const THUMBNAIL_LIMIT: usize = 128 * 1024;

pub(crate) fn ensure_tables(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS prototypes (
            id TEXT PRIMARY KEY, name TEXT NOT NULL, entry TEXT NOT NULL, project TEXT, iteration TEXT,
            updated_at INTEGER NOT NULL DEFAULT (unixepoch()), thumbnail BLOB
        );
        CREATE INDEX IF NOT EXISTS prototypes_updated_idx ON prototypes(updated_at);
        CREATE TABLE IF NOT EXISTS prototype_files (
            prototype TEXT NOT NULL REFERENCES prototypes(id) ON DELETE CASCADE,
            path TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY(prototype,path)
        );",
    ).map_err(error)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrototypeSummary {
    code: String,
    id: String,
    name: String,
    group: DocumentGroup,
    updated_at: i64,
    has_thumbnail: bool,
}

#[tauri::command]
pub async fn list_prototypes(
    app: tauri::AppHandle,
    offset: Option<u32>,
    grouped: Option<bool>,
) -> Result<serde_json::Value> {
    access(app, move |store| {
        let offset = offset.unwrap_or_default();
        let total: i64 = store.db.query_row("SELECT count(*) FROM prototypes", [], |r|r.get(0)).map_err(error)?;
        // Rank projects by their newest entry, then retain newest-first order inside each.
        let sql = if grouped.unwrap_or(false) {
            "WITH ranked AS (
                SELECT rowid AS rid, project, row_number() OVER (ORDER BY updated_at DESC,rowid DESC) AS pos FROM prototypes
             ), ordered AS (
                SELECT rid,pos,min(pos) OVER (PARTITION BY project) AS first_pos FROM ranked ORDER BY first_pos,pos LIMIT 20 OFFSET ?1
             )
             SELECT id,name,project,iteration,updated_at,thumbnail IS NOT NULL,
                (SELECT code FROM business_numbers WHERE entity=prototypes.id AND prefix='YX')
             FROM ordered CROSS JOIN prototypes ON prototypes.rowid=ordered.rid ORDER BY first_pos,pos"
        } else {
            "SELECT id,name,project,iteration,updated_at,thumbnail IS NOT NULL,
                (SELECT code FROM business_numbers WHERE entity=prototypes.id AND prefix='YX')
             FROM prototypes ORDER BY updated_at DESC, rowid DESC LIMIT 20 OFFSET ?1"
        };
        let mut query = store.db.prepare(sql).map_err(error)?;
        let rows = query
            .query_map([offset], |row| {
                Ok(PrototypeSummary {
                    code:row.get(6)?,
                    id: row.get(0)?,
                    name: row.get(1)?,
                    group: DocumentGroup::read(row, 2)?,
                    updated_at: row.get(4)?,
                    has_thumbnail: row.get(5)?,
                })
            })
            .map_err(error)?;
        let records = rows.collect::<rusqlite::Result<Vec<_>>>().map_err(error)?;
        Ok(serde_json::json!({"records":records,"total":total}))
    })
    .await
}

fn validate_group(
    db: &Connection,
    mut group: DocumentGroup,
    previous: Option<&str>,
) -> Result<DocumentGroup> {
    group.iteration = group
        .iteration
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    if let Some(project) = group.project.as_deref() {
        if Some(project) != previous {
            let exists: bool = db
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM records WHERE id=?1 AND kind='project' AND coalesce(json_extract(payload,'$.enabled'),1)<>0)",
                    [project],
                    |row| row.get(0),
                )
                .map_err(error)?;
            if !exists {
                return Err("所选项目已停用或不存在，请重新选择".into());
            }
        }
    } else if group.iteration.is_some() {
        return Err("请先选择项目".into());
    }
    if group
        .iteration
        .as_ref()
        .is_some_and(|value| value.chars().count() > 50 || value.contains(['\r', '\n']))
    {
        return Err("迭代名称无效或超过 50 个字符".into());
    }
    Ok(group)
}

fn thumbnail_bytes(data: String) -> Result<Vec<u8>> {
    if data.len() > THUMBNAIL_LIMIT.div_ceil(3) * 4 {
        return Err("原型缩略图超过大小限制".into());
    }
    let bytes = STANDARD.decode(data).map_err(error)?;
    if bytes.len() > THUMBNAIL_LIMIT || !bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return Err("原型缩略图格式无效".into());
    }
    Ok(bytes)
}

#[tauri::command]
pub async fn save_prototype(
    app: tauri::AppHandle,
    name: String,
    group: DocumentGroup,
    token: String,
    thumbnail: Option<String>,
) -> Result<()> {
    let package = app.state::<Preview>().get(&token)?;
    access(app, move |store| {
        let name = document_name(&name)?;
        let group = validate_group(&store.db, group, None)?;
        let thumbnail = thumbnail.map(thumbnail_bytes).transpose()?;
        let id = Uuid::new_v4().to_string();
        let tx = store.db.transaction().map_err(error)?;
        tx.execute(
            "INSERT INTO prototypes (id,name,entry,project,iteration,thumbnail) VALUES (?1,?2,?3,?4,?5,?6)",
            params![id, name, package.entry, group.project, group.iteration, thumbnail],
        ).map_err(error)?;
        write_files(&tx,&id,&package)?;
        tx.commit().map_err(error)
    }).await
}

fn write_files(db: &Connection, id: &str, package: &Prototype) -> Result<()> {
    let mut insert = db
        .prepare("INSERT INTO prototype_files VALUES (?1,?2,?3)")
        .map_err(error)?;
    for (path, bytes) in &package.files {
        insert.execute(params![id, path, bytes]).map_err(error)?;
    }
    Ok(())
}

fn update_package(
    db: &mut Connection,
    id: &str,
    name: &str,
    group: DocumentGroup,
    package: Option<&Prototype>,
    thumbnail: Option<String>,
) -> Result<()> {
    let tx = db.transaction().map_err(error)?;
    let previous: Option<String> = tx
        .query_row("SELECT project FROM prototypes WHERE id=?1", [id], |row| {
            row.get(0)
        })
        .optional()
        .map_err(error)?
        .ok_or("原型已不存在")?;
    let group = validate_group(&tx, group, previous.as_deref())?;
    tx.execute(
        "UPDATE prototypes SET name=?2,project=?3,iteration=?4,updated_at=unixepoch() WHERE id=?1",
        params![id, document_name(name)?, group.project, group.iteration],
    )
    .map_err(error)?;
    if let Some(package) = package {
        let thumbnail = thumbnail.map(thumbnail_bytes).transpose()?;
        tx.execute(
            "UPDATE prototypes SET entry=?2,thumbnail=?3 WHERE id=?1",
            params![id, package.entry, thumbnail],
        )
        .map_err(error)?;
        tx.execute("DELETE FROM prototype_files WHERE prototype=?1", [id])
            .map_err(error)?;
        write_files(&tx, id, package)?;
    }
    tx.commit().map_err(error)
}

#[tauri::command]
pub async fn update_prototype(
    app: tauri::AppHandle,
    id: Uuid,
    name: String,
    group: DocumentGroup,
    token: Option<String>,
    thumbnail: Option<String>,
) -> Result<()> {
    let package = token
        .map(|key| app.state::<Preview>().get(&key))
        .transpose()?;
    access(app, move |store| {
        update_package(
            &mut store.db,
            &id.to_string(),
            &name,
            group,
            package.as_deref(),
            thumbnail,
        )
    })
    .await
}

#[tauri::command]
pub async fn prototype_thumbnail(
    app: tauri::AppHandle,
    id: Uuid,
    max_edge: Option<u32>,
) -> Result<Response> {
    let bytes = access(app, move |store| {
        store
            .db
            .query_row(
                "SELECT thumbnail FROM prototypes WHERE id=?1 AND thumbnail IS NOT NULL",
                [id.to_string()],
                |row| row.get::<_, Vec<u8>>(0),
            )
            .map_err(error)
    })
    .await?;
    // Do not hold the library mutex while ImageIO decodes a card.
    #[cfg(target_os = "macos")]
    if let Some(edge @ (320 | 480)) = max_edge {
        return tauri::async_runtime::spawn_blocking(move || {
            Response::new(display_thumbnail(bytes, edge))
        })
        .await
        .map_err(error);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = max_edge;
    Ok(Response::new(bytes))
}

#[cfg(target_os = "macos")]
fn display_thumbnail(original: Vec<u8>, edge: u32) -> Vec<u8> {
    extern "C" {
        fn almanac_thumbnail(
            data: *const u8,
            length: usize,
            edge: u32,
            output: *mut u8,
            capacity: usize,
        ) -> usize;
    }
    let mut output = vec![0; 512 * 1024];
    // ImageIO returns zero for small, unsupported or unreadable images.
    let size = unsafe {
        almanac_thumbnail(
            original.as_ptr(),
            original.len(),
            edge,
            output.as_mut_ptr(),
            output.len(),
        )
    };
    if size == 0 {
        return original;
    }
    output.truncate(size);
    output
}

fn entry_path(db: &Connection, id: &str) -> Result<String> {
    db.query_row("SELECT entry FROM prototypes WHERE id=?1", [id], |row| {
        row.get(0)
    })
    .optional()
    .map_err(error)?
    .ok_or_else(|| "原型已不存在".into())
}

#[tauri::command]
pub async fn preview_saved_prototype(app: tauri::AppHandle, id: Uuid) -> Result<PreviewLocation> {
    let handle = app.clone();
    access(app, move |store| {
        let id = id.to_string();
        let entry = entry_path(&store.db, &id)?;
        let mut query = store
            .db
            .prepare("SELECT path,data FROM prototype_files WHERE prototype=?1")
            .map_err(error)?;
        let files = query
            .query_map([&id], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(error)?
            .collect::<rusqlite::Result<_>>()
            .map_err(error)?;
        handle.state::<Preview>().show(Prototype { entry, files })
    })
    .await
}

fn safe_path(root: &Path, file: &str) -> Result<PathBuf> {
    let path = Path::new(file);
    if file.is_empty()
        || file.contains(['\\', ':'])
        || !path
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
    {
        return Err("原型资源路径无效".into());
    }
    Ok(root.join(path))
}

// Restoring another library can reuse the same monthly sequence.
fn preview_folder(root: &Path, id: &str, code: &str) -> Result<PathBuf> {
    if code.len() != 12 || !code.starts_with("YX") || !code[2..].bytes().all(|b| b.is_ascii_digit())
    {
        return Err("原型编号无效".into());
    }
    Ok(root.join(format!(
        "原型 {code}-{}",
        &crate::library::digest(id.as_bytes())[..8]
    )))
}

pub fn migrate_previews(db: &Connection, parent: &Path) -> Result<()> {
    let root = parent.join("prototype-previews");
    if !fs::symlink_metadata(&root).is_ok_and(|m| m.is_dir()) {
        return Ok(());
    }
    let mut stmt = db
        .prepare(
            "SELECT id,code FROM prototypes JOIN business_numbers ON entity=id WHERE prefix='YX'",
        )
        .map_err(error)?;
    let mut rows = stmt.query([]).map_err(error)?;
    while let Some(row) = rows.next().map_err(error)? {
        let id: String = row.get(0).map_err(error)?;
        if Uuid::parse_str(&id).is_err() {
            continue;
        }
        let old = root.join(&id);
        if fs::symlink_metadata(&old).is_ok_and(|m| m.is_dir()) {
            let new = preview_folder(&root, &id, &row.get::<_, String>(1).map_err(error)?)?;
            if matches!(fs::symlink_metadata(&new),Err(e) if e.kind()==std::io::ErrorKind::NotFound)
            {
                fs::rename(old, new).map_err(error)?;
            }
        }
    }
    Ok(())
}

fn cache_path(db: &Connection, root: &Path, id: &str) -> Result<PathBuf> {
    let code: String = db
        .query_row(
            "SELECT code FROM business_numbers WHERE entity=?1 AND prefix='YX'",
            [id],
            |r| r.get(0),
        )
        .map_err(error)?;
    preview_folder(root, id, &code)
}

// The OS/browser opens runtime HTML by its standard extension. Keep the
// archived path and payload untouched; create a standard entry in the same
// runtime folder so relative references remain valid.
fn browser_entry(db: &Connection, id: &str, entry: &str) -> Result<String> {
    let standard = crate::file_formats::standard_name(entry);
    if standard == entry {
        return Ok(standard);
    }
    let occupied: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM prototype_files WHERE prototype=?1 AND path=?2 COLLATE NOCASE)",
        params![id, standard], |row| row.get(0),
    ).map_err(error)?;
    if !occupied {
        return Ok(standard);
    }
    let path = Path::new(&standard);
    let suffix = path.extension().and_then(|item| item.to_str()).ok_or("原型入口无效")?;
    let stem = path.file_stem().and_then(|item| item.to_str()).ok_or("原型入口无效")?;
    for n in 1..=256 {
        let name = path.with_file_name(format!("{stem} (EngDesign {n}).{suffix}"));
        let name = name.to_str().ok_or("原型入口无效")?;
        let occupied: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM prototype_files WHERE prototype=?1 AND path=?2 COLLATE NOCASE)",
            params![id, name], |row| row.get(0),
        ).map_err(error)?;
        if !occupied { return Ok(name.to_owned()); }
    }
    Err("原型浏览器入口名称冲突".into())
}

fn ensure_browser_entry(folder: &Path, entry: &str, standard: &str) -> Result<PathBuf> {
    let original = safe_path(folder, entry)?;
    let target = safe_path(folder, standard)?;
    let canonical = folder.canonicalize().map_err(error)?;
    let real = original.canonicalize().map_err(error)?;
    if !real.starts_with(&canonical) || !fs::symlink_metadata(&original).map_err(error)?.is_file() {
        return Err("原型预览目录无效".into());
    }
    if original == target {
        return Ok(target);
    }
    match fs::symlink_metadata(&target) {
        Ok(meta) if meta.is_file() && target.canonicalize().map_err(error)?.starts_with(&canonical) => return Ok(target),
        Ok(_) => return Err("原型浏览器入口路径冲突".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
        Err(e) => return Err(error(e)),
    }
    let parent = target.parent().ok_or("原型入口无效")?;
    if !parent.canonicalize().map_err(error)?.starts_with(&canonical) {
        return Err("原型入口路径越界".into());
    }
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(error)?;
    std::io::copy(&mut fs::File::open(&original).map_err(error)?, temp.as_file_mut()).map_err(error)?;
    temp.persist_noclobber(&target).map_err(error)?;
    Ok(target)
}

fn materialize(db: &Connection, root: &Path, id: &str, entry: &str) -> Result<PathBuf> {
    fs::create_dir_all(root).map_err(error)?;
    if !fs::symlink_metadata(root)
        .map_err(error)?
        .file_type()
        .is_dir()
    {
        return Err("原型预览目录无效".into());
    }
    let folder = cache_path(db, root, id)?;
    let standard = browser_entry(db, id, entry)?;
    let target = safe_path(&folder, &standard)?;
    if let Ok(metadata) = fs::symlink_metadata(&folder) {
        if !metadata.file_type().is_dir() {
            return Err("原型预览目录无效".into());
        }
        return ensure_browser_entry(&folder, entry, &standard);
    }
    let staging = folder.with_extension("生成中");
    fs::create_dir(&staging).map_err(error)?;
    let result = (|| {
        let mut query = db
            .prepare("SELECT path,data FROM prototype_files WHERE prototype=?1")
            .map_err(error)?;
        let mut rows = query.query([id]).map_err(error)?;
        while let Some(row) = rows.next().map_err(error)? {
            let path = safe_path(
                &staging,
                row.get_ref(0).map_err(error)?.as_str().map_err(error)?,
            )?;
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent).map_err(error)?;
            }
            let bytes = row.get_ref(1).map_err(error)?.as_blob().map_err(error)?;
            fs::File::create_new(path)
                .map_err(error)?
                .write_all(bytes)
                .map_err(error)?;
        }
        ensure_browser_entry(&staging, entry, &standard)?;
        fs::rename(&staging, &folder).map_err(error)
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&staging);
    }
    result?;
    Ok(target)
}

#[tauri::command]
pub async fn open_saved_prototype(app: tauri::AppHandle, id: Uuid) -> Result<()> {
    let path = access(app, move |store| {
        let id = id.to_string();
        let entry = entry_path(&store.db, &id)?;
        let root = store
            .path
            .parent()
            .ok_or("数据目录无效")?
            .join("prototype-previews");
        materialize(&store.db, &root, &id, &entry)
    })
    .await?;
    let target = tauri::Url::from_file_path(path).map_err(|_| "无法打开原型文件")?;
    launch_external(target.as_str())
}

#[tauri::command]
pub async fn delete_prototype(app: tauri::AppHandle, id: Uuid) -> Result<()> {
    access(app, move |store| {
        let id = id.to_string();
        if store
            .db
            .execute("DELETE FROM prototypes WHERE id=?1", [&id])
            .map_err(error)?
            == 0
        {
            return Err("原型已不存在".into());
        }
        if let Some(parent) = store.path.parent() {
            let root = parent.join("prototype-previews");
            if fs::symlink_metadata(&root).is_ok_and(|m| m.is_dir()) {
                if let Ok(folder) = cache_path(&store.db, &root, &id) {
                    let _ = fs::remove_dir_all(folder);
                }
                let _ = fs::remove_dir_all(root.join(id));
            }
        }
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn display_copy_keeps_small_images_and_falls_back_on_invalid_input() {
        let original = include_bytes!("../icons/icon.png").to_vec();
        assert_eq!(display_thumbnail(original.clone(), 512), original);
        let scaled = display_thumbnail(original.clone(), 320);
        assert_ne!(scaled, original);
        assert_eq!(display_thumbnail(scaled.clone(), 320), scaled);
        assert_eq!(display_thumbnail(vec![1, 2], 320), [1, 2]);
    }

    #[test]
    fn replacement_keeps_identity_and_rolls_back_invalid_thumbnail() {
        let temp = tempfile::tempdir().unwrap();
        let mut store = crate::store::Store::open(temp.path().join("db/test.sqlite")).unwrap();
        store
            .db
            .execute_batch(
                "INSERT INTO prototypes (id,name,entry,project) VALUES ('id','旧','old.html','p');
            INSERT INTO prototype_files VALUES ('id','old.html',x'01')",
            )
            .unwrap();
        crate::library::refresh(&store, false).unwrap();
        let code: String = store
            .db
            .query_row(
                "SELECT code FROM business_numbers WHERE entity='id'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let folder = temp.path().join(format!("原型/未分组/旧 ({code})"));
        assert!(folder.join("old.html").exists());
        let package = Prototype {
            entry: "new.html".into(),
            files: [("new.html".into(), vec![10]), ("asset.js".into(), vec![20])].into(),
        };
        let replace = |db: &mut Connection, thumb: String| {
            update_package(
                db,
                "id",
                "新",
                DocumentGroup {
                    project: Some("p".into()),
                    iteration: None,
                },
                Some(&package),
                Some(thumb),
            )
        };
        assert!(replace(&mut store.db, "invalid".into()).is_err());
        assert_eq!(entry_path(&store.db, "id").unwrap(), "old.html");
        replace(&mut store.db, STANDARD.encode([255, 216, 255, 42])).unwrap();
        crate::library::refresh(&store, false).unwrap();
        assert!(!folder.join("old.html").exists());
        let next = temp.path().join(format!("原型/未分组/新 ({code})"));
        assert_eq!(fs::read(next.join("asset.js")).unwrap(), [20]);
        assert_eq!(entry_path(&store.db, "id").unwrap(), "new.html");
        assert!(store
            .db
            .query_row(
                "SELECT project='p' AND length(thumbnail)=4 FROM prototypes WHERE id='id'",
                [],
                |r| r.get::<_, bool>(0)
            )
            .unwrap());
    }

    #[test]
    fn managed_html_uses_standard_browser_entry_and_repairs_existing_cache() {
        let db = Connection::open_in_memory().unwrap();
        ensure_tables(&db).unwrap();
        db.execute("INSERT INTO prototypes(id,name,entry) VALUES('p','原型','index.enghtml')", []).unwrap();
        db.execute_batch("CREATE TABLE business_numbers(entity TEXT,prefix TEXT,code TEXT); INSERT INTO business_numbers VALUES('p','YX','YX2026120001');").unwrap();
        let html = b"<link rel='stylesheet' href='style.css'>";
        for (name, data) in [("index.enghtml",html.as_slice()),("style.css",b"body{}".as_slice())] {
            db.execute("INSERT INTO prototype_files VALUES('p',?1,?2)", params![name,data]).unwrap();
        }
        let folder = tempfile::tempdir().unwrap();
        let target = materialize(&db,folder.path(),"p","index.enghtml").unwrap();
        assert_eq!(target.extension().unwrap(),"html");
        assert_eq!(fs::read(&target).unwrap(),html);
        assert_eq!(fs::read(target.with_file_name("style.css")).unwrap(),b"body{}");
        assert_eq!(fs::read(target.with_file_name("index.enghtml")).unwrap(),html);
        // A previous version cached just the aliased entry.
        fs::remove_file(&target).unwrap();
        assert_eq!(materialize(&db,folder.path(),"p","index.enghtml").unwrap(),target);
        assert_eq!(fs::read(&target).unwrap(),html);
        // Never replace a user's existing browser cache.
        fs::write(&target,b"user edit").unwrap();
        assert_eq!(materialize(&db,folder.path(),"p","index.enghtml").unwrap(),target);
        assert_eq!(fs::read(&target).unwrap(),b"user edit");
    }

    #[test]
    fn archived_prototype_restores_relative_assets_without_overwriting_existing_preview() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        ensure_tables(&db).unwrap();
        db.execute(
            "INSERT INTO prototypes (id,name,entry) VALUES ('example','合同原型','index.html')",
            [],
        )
        .unwrap();
        for (name, bytes) in [
            (
                "index.html",
                b"<link rel='stylesheet' href='assets/app.css'>".as_slice(),
            ),
            ("assets/app.css", b"body { color: navy }".as_slice()),
        ] {
            db.execute(
                "INSERT INTO prototype_files VALUES ('example',?1,?2)",
                params![name, bytes],
            )
            .unwrap();
        }
        let directory = tempfile::tempdir().unwrap();
        db.execute_batch("CREATE TABLE business_numbers(entity TEXT,prefix TEXT,code TEXT); INSERT INTO business_numbers VALUES('example','YX','YX2026120001');").unwrap();
        let target = materialize(&db, directory.path(), "example", "index.html").unwrap();
        assert!(target.is_file());
        assert!(target.to_string_lossy().contains("YX2026120001"));
        assert_eq!(
            fs::read(target.with_file_name("assets").join("app.css")).unwrap(),
            b"body { color: navy }"
        );
        assert_eq!(
            materialize(&db, directory.path(), "example", "index.html").unwrap(),
            target
        );
        assert!(safe_path(directory.path(), "../outside.html").is_err());
        db.execute("DELETE FROM prototypes WHERE id='example'", [])
            .unwrap();
        let count = db
            .query_row("SELECT count(*) FROM prototype_files", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap();
        assert_eq!(count, 0);
    }
}

#[test]
fn migrate_preview_preserves_files_and_never_merges_conflicts() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("prototype-previews");
    let id = Uuid::new_v4().to_string();
    let old = root.join(&id);
    fs::create_dir_all(&old).unwrap();
    fs::write(old.join("index.html"), "original").unwrap();
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch("CREATE TABLE prototypes(id TEXT);CREATE TABLE business_numbers(entity TEXT,code TEXT,prefix TEXT);").unwrap();
    db.execute("INSERT INTO prototypes VALUES(?1)", [&id])
        .unwrap();
    db.execute(
        "INSERT INTO business_numbers VALUES(?1,'YX2026120001','YX')",
        [&id],
    )
    .unwrap();
    migrate_previews(&db, temp.path()).unwrap();
    assert!(!old.exists());
    let new = cache_path(&db, &root, &id).unwrap();
    fs::create_dir(&old).unwrap();
    migrate_previews(&db, temp.path()).unwrap();
    assert!(old.exists());
    assert_eq!(
        fs::read_to_string(new.join("index.html")).unwrap(),
        "original"
    );
}
