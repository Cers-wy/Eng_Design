// SQLite remains the transactional source for sync and restores. Materialize portable files
// outside the database, remembering hashes locally so external edits are never overwritten.
use crate::{
    access,
    data_location::DATABASE_NAME,
    error,
    store::{Result, Store},
};
use rusqlite::{Connection, MAIN_DB};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Component, Path, PathBuf},
};
use tauri::Manager;

const DATABASE: &str = "数据库/almanac.sqlite";
const INDEX: &str = ".engdesign-files.json";
pub struct Location(pub PathBuf);
type Manifest = BTreeMap<PathBuf, String>;

pub fn root(store: &Store) -> &Path {
    store.path.parent().unwrap().parent().unwrap()
}
fn atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut file =
        tempfile::NamedTempFile::new_in(path.parent().ok_or("路径无效")?).map_err(error)?;
    file.write_all(bytes).map_err(error)?;
    file.as_file().sync_all().map_err(error)?;
    file.persist(path).map_err(error)?;
    Ok(())
}
fn safe_part(value: &str) -> Result<&str> {
    if value.is_empty()
        || value == "."
        || value == ".."
        || value.contains(['/', '\\', ':', '\0'])
        || value.ends_with([' ', '.'])
    {
        return Err("数据文件名无效".into());
    }
    Ok(value)
}
fn directory(base: &Path, relative: &Path) -> Result<PathBuf> {
    let mut path = base.to_owned();
    for part in relative.components() {
        let Component::Normal(name) = part else {
            return Err("数据目录越界".into());
        };
        safe_part(name.to_str().ok_or("目录编码无效")?)?;
        path.push(name);
        if !path.try_exists().map_err(error)? {
            fs::create_dir(&path).map_err(error)?;
        }
        if !fs::symlink_metadata(&path).map_err(error)?.is_dir() {
            return Err("数据目录不可重定向".into());
        }
    }
    Ok(path)
}
fn regular(path: &Path) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() => Ok(true),
        Ok(_) => Err(format!("文件路径冲突：{}", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(error(e)),
    }
}
fn digest(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}
fn check_file(path: &Path) -> Result<String> {
    let mut hash = Sha256::new();
    std::io::copy(&mut fs::File::open(path).map_err(error)?, &mut hash).map_err(error)?;
    Ok(format!("{:x}", hash.finalize()))
}
pub fn schema(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS meeting_notes(document TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS project_folders(project TEXT PRIMARY KEY,folder TEXT NOT NULL UNIQUE COLLATE NOCASE);
    CREATE TEMP TABLE IF NOT EXISTS export_pending(kind TEXT PRIMARY KEY);").map_err(error)?;
    db.execute_batch("CREATE TEMP TABLE IF NOT EXISTS edited_markdown(id TEXT PRIMARY KEY);
        CREATE TEMP TRIGGER IF NOT EXISTS mirror_markdown AFTER UPDATE OF markdown ON main.documents WHEN new.name=old.name BEGIN
        INSERT INTO edited_markdown VALUES(new.id) ON CONFLICT DO NOTHING; END;").map_err(error)?;
    for (table, kind) in [
        ("documents", "文档"),
        ("document_groups", "文档"),
        ("meeting_notes", "文档"),
        ("document_assets", "文档"),
        ("files", "附件"),
        ("prototype_files", "原型"),
        ("document_prototype_files", "原型"),
    ] {
        for op in ["INSERT", "UPDATE", "DELETE"] {
            let condition = if table == "documents" && op == "UPDATE" {
                "WHEN new.name<>old.name"
            } else {
                ""
            };
            db.execute_batch(&format!("CREATE TEMP TRIGGER IF NOT EXISTS mirror_{table}_{op} AFTER {op} ON main.{table} {condition} BEGIN INSERT INTO export_pending VALUES('{kind}') ON CONFLICT DO NOTHING; END;")).map_err(error)?;
        }
    }
    folders(db)
}
pub fn folders(db: &Connection) -> Result<()> {
    let mut stmt=db.prepare("SELECT DISTINCT g.project,coalesce(json_extract(r.payload,'$.title'),'原项目') FROM document_groups g LEFT JOIN records r ON r.id=g.project WHERE NOT EXISTS (SELECT 1 FROM project_folders f WHERE f.project=g.project)").map_err(error)?;
    let missing = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(error)?;
    for (key, name) in missing {
        let clean = crate::documents::markdown_copy_name(&format!("{name}.md"));
        let stem = clean.trim_end_matches(".md");
        let mut folder = stem.to_owned();
        for n in 2.. {
            if !folder.is_empty()
                && folder != "未分组"
                && db
                    .execute(
                        "INSERT OR IGNORE INTO project_folders VALUES(?1,?2)",
                        [&key, &folder],
                    )
                    .map_err(error)?
                    == 1
            {
                break;
            }
            folder = format!("{stem} ({n})");
        }
    }
    Ok(())
}
pub fn document_dir(db: &Connection, id: &str) -> Result<PathBuf> {
    let (meeting,folder):(bool,Option<String>)=db.query_row("SELECT EXISTS(SELECT 1 FROM meeting_notes WHERE document=?1),(SELECT folder FROM project_folders JOIN document_groups USING(project) WHERE document=?1)",[id],|r|Ok((r.get(0)?,r.get(1)?))).map_err(error)?;
    Ok(if meeting {
        PathBuf::from("文档/会议纪要")
    } else {
        PathBuf::from("文档/PRD").join(safe_part(folder.as_deref().unwrap_or("未分组"))?)
    })
}
struct Mirror<'a> {
    base: &'a Path,
    old: Manifest,
    next: Manifest,
}
impl Mirror<'_> {
    fn put(&mut self, relative: PathBuf, data: &[u8]) -> Result<()> {
        let parent = directory(self.base, relative.parent().ok_or("路径无效")?)?;
        let path = parent.join(safe_part(
            relative
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or("文件名无效")?,
        )?);
        let hash = digest(data);
        let same = if regular(&path)? {
            let actual = check_file(&path)?;
            if actual != hash && self.old.get(&relative) != Some(&actual) {
                return Err(format!(
                    "已保留外部修改，请移走冲突文件后重试：{}",
                    path.display()
                ));
            }
            actual == hash
        } else {
            false
        };
        if !same {
            atomic(&path, data)?;
        }
        self.next.insert(relative, hash);
        Ok(())
    }
}
pub fn refresh(store: &Store, all: bool) -> Result<()> {
    let db = &store.db;
    let base = root(store);
    let mut pending = db
        .prepare("SELECT kind FROM export_pending")
        .map_err(error)?;
    let kinds = pending
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(error)?;
    let edited: bool = db
        .query_row("SELECT EXISTS(SELECT 1 FROM edited_markdown)", [], |r| {
            r.get(0)
        })
        .map_err(error)?;
    if !all && kinds.is_empty() && !edited {
        return Ok(());
    }
    let changed = |kind: &str| all || kinds.iter().any(|v| v == kind);
    let index = base.join(INDEX);
    let old: Manifest = if regular(&index)? {
        serde_json::from_slice(&fs::read(&index).map_err(error)?).map_err(error)?
    } else {
        Manifest::new()
    };
    let mut m = Mirror {
        base,
        old,
        next: Manifest::new(),
    };
    if changed("文档") || edited {
        folders(db)?;
        let mut stmt = db
            .prepare("SELECT id,name,CASE WHEN ?1 OR id IN (SELECT id FROM edited_markdown) THEN markdown END FROM documents ORDER BY rowid")
            .map_err(error)?;
        let mut rows = stmt.query([changed("文档")]).map_err(error)?;
        let mut used = std::collections::HashSet::new();
        while let Some(row) = rows.next().map_err(error)? {
            let id: String = row.get(0).map_err(error)?;
            let dir = document_dir(db, &id)?;
            let name =
                crate::documents::markdown_copy_name(&row.get::<_, String>(1).map_err(error)?);
            let mut file = dir.join(&name);
            let (stem, ext) = name.rsplit_once('.').unwrap();
            let mut n = 2;
            while !used.insert(file.to_string_lossy().to_lowercase()) {
                file = dir.join(format!("{stem} ({n}).{ext}"));
                n += 1;
            }
            if row.get_ref(2).map_err(error)?.data_type() == rusqlite::types::Type::Null {
                continue;
            }
            m.put(
                file,
                row.get_ref(2).map_err(error)?.as_bytes().map_err(error)?,
            )?;
        }
    }
    for (kind, sql) in [
        ("附件", "SELECT id,name,data FROM files"),
        ("原型", "SELECT prototype,path,data FROM prototype_files"),
        (
            "原型",
            "SELECT document,path,data FROM document_prototype_files",
        ),
        ("文档", "SELECT document,name,data FROM document_assets"),
    ] {
        if !changed(kind) {
            continue;
        }
        let mut stmt = db.prepare(sql).map_err(error)?;
        let mut rows = stmt.query([]).map_err(error)?;
        while let Some(row) = rows.next().map_err(error)? {
            let id: String = row.get(0).map_err(error)?;
            safe_part(&id)?;
            let name: String = row.get(1).map_err(error)?;
            let mut path = if kind == "文档" {
                document_dir(db, &id)?.join(format!("almanac-images-{id}"))
            } else {
                let mut dir = PathBuf::from(kind);
                if sql.contains("document_prototype_files") {
                    dir.push("文档关联");
                }
                dir.join(id)
            };
            for part in name.split('/') {
                path.push(safe_part(part)?);
            }
            m.put(
                path,
                row.get_ref(2).map_err(error)?.as_bytes().map_err(error)?,
            )?;
        }
    }
    for (relative, hash) in m.old {
        let Some(kind) = relative.iter().next().and_then(|v| v.to_str()) else {
            continue;
        };
        if !matches!(kind, "附件" | "文档" | "原型") {
            continue;
        }
        if !changed(kind) {
            m.next.entry(relative).or_insert(hash);
            continue;
        }
        if m.next.contains_key(&relative) {
            continue;
        }
        let path = directory(base, relative.parent().ok_or("路径无效")?)?
            .join(relative.file_name().ok_or("文件名无效")?);
        if regular(&path)?
            && check_file(&path)? == hash
            && !m.next.keys().any(|p| {
                p.to_string_lossy().to_lowercase() == relative.to_string_lossy().to_lowercase()
            })
        {
            fs::remove_file(path).map_err(error)?;
        }
    }
    atomic(&index, &serde_json::to_vec(&m.next).map_err(error)?)?;
    db.execute_batch("DELETE FROM export_pending; DELETE FROM edited_markdown;")
        .map_err(error)?;
    Ok(())
}
fn prepare(base: &Path) -> Result<()> {
    for dir in ["数据库", "附件", "文档/会议纪要", "文档/PRD", "原型"] {
        directory(base, Path::new(dir))?;
    }
    Ok(())
}
fn copy_local(from: &Path, to: &Path) -> Result<()> {
    let src = from.join("before-restore.sqlite");
    let target = to.join("before-restore.sqlite");
    if regular(&src)? && !regular(&target)? {
        let mut file = tempfile::NamedTempFile::new_in(to).map_err(error)?;
        std::io::copy(&mut fs::File::open(src).map_err(error)?, file.as_file_mut())
            .map_err(error)?;
        file.as_file().sync_all().map_err(error)?;
        file.persist_noclobber(target).map_err(error)?;
    }
    Ok(())
}
pub fn start(config: &Path, default: PathBuf) -> Result<Store> {
    fs::create_dir_all(config).map_err(error)?;
    let pointer = config.join("library.json");
    let configured = regular(&pointer)?;
    let base: PathBuf = if configured {
        serde_json::from_slice(&fs::read(pointer).map_err(error)?).map_err(error)?
    } else {
        default
    };
    if configured && !regular(&base.join(DATABASE))? {
        return Err("保存位置不可用，请重新连接数据盘后再启动".into());
    }
    fs::create_dir_all(&base).map_err(error)?;
    let base = base.canonicalize().map_err(error)?;
    prepare(&base)?;
    let path = base.join(DATABASE);
    if !configured && !regular(&path)? {
        copy_local(config, path.parent().unwrap())?;
        crate::data_location::migrate_legacy(&config.join(DATABASE_NAME), &path)?;
    }
    let mut store = Store::open(path)?;
    store.config_dir = config.to_owned();
    if !configured {
        atomic(
            &config.join("library.json"),
            &serde_json::to_vec(&base).map_err(error)?,
        )?;
    }
    // A conflict in a portable copy must not lock users out of their database.
    if let Err(message) = refresh(&store, true) {
        store.mirror_warning = Some(message);
        store
            .db
            .execute_batch("INSERT OR IGNORE INTO export_pending VALUES('文档'),('原型'),('附件');")
            .map_err(error)?;
    }
    Ok(store)
}
fn relocate(store: &mut Store, config: &Path, folder: PathBuf) -> Result<PathBuf> {
    let base = folder.canonicalize().map_err(error)?;
    let current = root(store);
    if base.starts_with(current) || current.starts_with(&base) || base.starts_with(config) {
        return Err("请选择与当前数据目录分开的空文件夹".into());
    }
    if fs::read_dir(&base)
        .map_err(error)?
        .any(|entry| entry.map_or(true, |e| e.file_name() != ".DS_Store"))
    {
        return Err("请选择空文件夹，避免覆盖已有资料".into());
    }
    refresh(store, true)?;
    let stage = tempfile::Builder::new()
        .prefix(".migration-")
        .tempdir_in(&base)
        .map_err(error)?;
    prepare(stage.path())?;
    let path = stage.path().join(DATABASE);
    store.db.backup(MAIN_DB, &path, None).map_err(error)?;
    copy_local(store.path.parent().unwrap(), path.parent().unwrap())?;
    {
        let next = Store::open(path)?;
        let ok: String = next
            .db
            .query_row("PRAGMA integrity_check", [], |row| row.get(0))
            .map_err(error)?;
        if ok != "ok" {
            return Err("数据库迁移校验失败".into());
        }
        refresh(&next, true)?;
    }
    for name in ["附件", "文档", "原型", INDEX, "数据库"] {
        fs::rename(stage.path().join(name), base.join(name)).map_err(error)?;
    }
    let mut next = Store::open(base.join(DATABASE))?;
    next.config_dir = config.to_owned();
    atomic(
        &config.join("library.json"),
        &serde_json::to_vec(&base).map_err(error)?,
    )?;
    *store = next;
    Ok(base)
}
#[tauri::command]
pub async fn data_folder(app: tauri::AppHandle) -> Result<(PathBuf, Option<String>)> {
    access(app, |s| Ok((root(s).to_owned(), s.mirror_warning.clone()))).await
}
#[tauri::command]
pub async fn move_library(app: tauri::AppHandle, folder: PathBuf) -> Result<PathBuf> {
    let config = app.state::<Location>().0.clone();
    access(app, move |s| relocate(s, &config, folder)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn migrate_and_reopen_with_historical_folders_and_assets() {
        let temp = tempfile::tempdir().unwrap();
        let config = temp.path().join("old");
        let original = Store::open(config.join(DATABASE_NAME)).unwrap();
        fs::write(config.join("git-credentials.json"), "test-only").unwrap();
        original.db.execute_batch(r#"INSERT INTO records VALUES('p','project','{"title":"首个项目"}',NULL);
        INSERT INTO files VALUES('a','p','test.txt',0,x'4142');
        INSERT INTO documents(id,name,markdown) VALUES('d','说明.md','Hello'),('e','2026-12-14 例会.md','测试');
        INSERT INTO document_groups VALUES('d','p','v1');
        INSERT INTO meeting_notes VALUES('e');
        INSERT INTO prototypes(id,name,entry) VALUES('p1','界面','index.html');
        INSERT INTO prototype_files VALUES('p1','assets/main.js',x'4142');"#).unwrap();
        let default = temp.path().join("default");
        let mut store = start(&config, default.clone()).unwrap();
        store
            .db
            .execute_batch(
                r#"UPDATE records SET payload='{"title":"新名称"}' WHERE id='p';
            UPDATE documents SET markdown='Updated' WHERE id='d';"#,
            )
            .unwrap();
        refresh(&store, false).unwrap();
        let target = temp.path().join("target");
        fs::create_dir(&target).unwrap();
        relocate(&mut store, &config, target.clone()).unwrap();
        drop(store);
        let store = start(&config, default.clone()).unwrap();
        assert_eq!(root(&store), target.canonicalize().unwrap());
        for (file, contents) in [
            ("文档/PRD/首个项目/说明.md", "Updated"),
            ("文档/会议纪要/2026-12-14 例会.md", "测试"),
            ("附件/a/test.txt", "AB"),
            ("原型/p1/assets/main.js", "AB"),
        ] {
            assert_eq!(fs::read_to_string(target.join(file)).unwrap(), contents);
        }
        assert!(default.join(DATABASE).exists());
        assert_eq!(store.config_dir, config);
        assert!(!target.join("数据库/git-credentials.json").exists());
        store
            .db
            .execute("UPDATE documents SET markdown='Round two' WHERE id='d'", [])
            .unwrap();
        refresh(&store, false).unwrap();
        assert_eq!(
            fs::read_to_string(target.join("文档/PRD/首个项目/说明.md")).unwrap(),
            "Round two"
        );
        store
            .db
            .execute("DELETE FROM documents WHERE id='e'", [])
            .unwrap();
        refresh(&store, false).unwrap();
        assert!(!target.join("文档/会议纪要/2026-12-14 例会.md").exists());
    }
    #[test]
    fn refuses_overlap_nonempty_and_external_overwrites() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("config");
        let default = dir.path().join("default");
        let mut store = start(&config, default.clone()).unwrap();
        assert!(relocate(&mut store, &config, default.join("附件")).is_err());
        let other = dir.path().join("target");
        fs::create_dir(&other).unwrap();
        fs::write(other.join("keep"), "keep").unwrap();
        assert!(relocate(&mut store, &config, other).is_err());
        store
            .db
            .execute(
                "INSERT INTO documents(id,name,markdown) VALUES('d','说明.md','Hello')",
                [],
            )
            .unwrap();
        refresh(&store, false).unwrap();
        let file = default.join("文档/PRD/未分组/说明.md");
        fs::write(&file, "external").unwrap();
        assert!(refresh(&store, true).is_err());
        assert_eq!(fs::read_to_string(file).unwrap(), "external");
        drop(store);
        let store = start(&config, default.clone()).unwrap();
        assert!(store.mirror_warning.is_some());
        assert_eq!(root(&store), default.canonicalize().unwrap());
    }
}
