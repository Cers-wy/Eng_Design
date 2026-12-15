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
        CREATE TABLE IF NOT EXISTS prototype_files (
            prototype TEXT NOT NULL REFERENCES prototypes(id) ON DELETE CASCADE,
            path TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY(prototype,path)
        );",
    ).map_err(error)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrototypeSummary {
    id: String,
    name: String,
    group: DocumentGroup,
    updated_at: i64,
    has_thumbnail: bool,
}

#[tauri::command]
pub async fn list_prototypes(app: tauri::AppHandle) -> Result<Vec<PrototypeSummary>> {
    access(app, |store| {
        let mut query = store
            .db
            .prepare(
                "SELECT id,name,project,iteration,updated_at,thumbnail IS NOT NULL FROM prototypes
             ORDER BY updated_at DESC, rowid DESC",
            )
            .map_err(error)?;
        let rows = query
            .query_map([], |row| {
                Ok(PrototypeSummary {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    group: DocumentGroup::read(row, 2)?,
                    updated_at: row.get(4)?,
                    has_thumbnail: row.get(5)?,
                })
            })
            .map_err(error)?;
        rows.collect::<rusqlite::Result<_>>().map_err(error)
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
pub async fn prototype_thumbnail(app: tauri::AppHandle, id: Uuid) -> Result<Response> {
    access(app, move |store| {
        let bytes = store
            .db
            .query_row(
                "SELECT thumbnail FROM prototypes WHERE id=?1 AND thumbnail IS NOT NULL",
                [id.to_string()],
                |row| row.get::<_, Vec<u8>>(0),
            )
            .map_err(error)?;
        Ok(Response::new(bytes))
    })
    .await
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

fn materialize(db: &Connection, root: &Path, id: &str, entry: &str) -> Result<PathBuf> {
    fs::create_dir_all(root).map_err(error)?;
    if !fs::symlink_metadata(root)
        .map_err(error)?
        .file_type()
        .is_dir()
    {
        return Err("原型预览目录无效".into());
    }
    let folder = root.join(id);
    let target = safe_path(&folder, entry)?;
    if let Ok(metadata) = fs::symlink_metadata(&folder) {
        if !metadata.file_type().is_dir()
            || !fs::symlink_metadata(&target).is_ok_and(|file| file.file_type().is_file())
        {
            return Err("原型预览目录无效".into());
        }
        return Ok(target);
    }
    let staging = root.join(Uuid::new_v4().to_string());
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
        if !safe_path(&staging, entry)?.is_file() {
            return Err("找不到原型入口文件".into());
        }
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
            let _ = fs::remove_dir_all(parent.join("prototype-previews").join(id));
        }
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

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
        let folder = temp.path().join("原型/id");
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
        assert_eq!(fs::read(folder.join("asset.js")).unwrap(), [20]);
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
        let target = materialize(&db, directory.path(), "example", "index.html").unwrap();
        assert!(target.is_file());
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
