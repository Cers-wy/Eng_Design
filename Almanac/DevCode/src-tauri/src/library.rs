// SQLite remains the transactional source for sync and restores. Materialize portable files
// outside the database, remembering hashes locally so external edits are never overwritten.
use crate::{
    access,
    data_location::DATABASE_NAME,
    error,
    store::{Result, Store},
};
use rusqlite::{params, Connection, MAIN_DB};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Component, Path, PathBuf},
};
use tauri::Manager;

pub const DATABASE: &str = "数据库/业务数据.sqlite";
const PREVIOUS_DATABASE: &str = "数据库/业务数据.engsqlite";
pub const INDEX: &str = ".engdesign-files.json";
pub struct Location(pub PathBuf);
type Manifest = BTreeMap<PathBuf, String>;

pub fn root(store: &Store) -> &Path {
    store.path.parent().unwrap().parent().unwrap()
}
pub(crate) fn atomic(path: &Path, bytes: &[u8]) -> Result<()> {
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
pub fn digest(data: &[u8]) -> String {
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
        ("meeting_notes", "原型"),
        ("document_assets", "文档"),
        ("files", "附件"),
        ("prototypes", "原型"),
        ("document_groups", "原型"),
        ("documents", "原型"),
        ("prototype_files", "原型"),
        ("document_prototype_files", "原型"),
    ] {
        for op in ["INSERT", "UPDATE", "DELETE"] {
            let condition = if table == "documents" && op == "UPDATE" {
                "WHEN new.name<>old.name"
            } else {
                ""
            };
            db.execute_batch(&format!("CREATE TEMP TRIGGER IF NOT EXISTS mirror_{table}_{op}_{kind} AFTER {op} ON main.{table} {condition} BEGIN INSERT INTO export_pending VALUES('{kind}') ON CONFLICT DO NOTHING; END;")).map_err(error)?;
        }
    }
    db.execute_batch("CREATE TEMP TRIGGER IF NOT EXISTS mirror_renames AFTER UPDATE ON main.records
        WHEN (new.kind='project' OR EXISTS(SELECT 1 FROM files WHERE owner=new.id))
        AND (new.payload->>'title' IS NOT old.payload->>'title' OR new.payload->>'project' IS NOT old.payload->>'project')
        BEGIN INSERT INTO export_pending VALUES('附件') ON CONFLICT DO NOTHING; END;").map_err(error)?;
    crate::numbers::install(db)?;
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
        let stem = clean.strip_suffix(".md").unwrap();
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
        let root = PathBuf::from("文档/会议纪要");
        match folder {
            Some(name) => root.join(safe_part(&name)?),
            None => root,
        }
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
        if self.next.contains_key(&relative) {
            return Err(format!("文件路径冲突：{}", relative.display()));
        }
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
    let changed = |kind: &str| {
        all || kinds.iter().any(|v| {
            v == kind || (v == "附件" && matches!(kind, "任务" | "需求" | "发票" | "原型"))
        })
    };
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
            let mut body: String = row.get(2).map_err(error)?;
            let code:String=db.query_row("SELECT code FROM business_numbers WHERE entity=?1 AND prefix=CASE WHEN EXISTS(SELECT 1 FROM meeting_notes WHERE document=?1) THEN 'ME' ELSE 'DO' END",[&id],|r|r.get(0)).map_err(error)?;
            let mut assets = db
                .prepare("SELECT name,CASE WHEN ?2 THEN data END FROM document_assets WHERE document=?1 ORDER BY name")
                .map_err(error)?;
            let mut images = assets.query(params![id, changed("文档")]).map_err(error)?;
            let mut i = 0;
            while let Some(image) = images.next().map_err(error)? {
                i += 1;
                let name: String = image.get(0).map_err(error)?;
                let ext = name.rsplit('.').next().unwrap();
                let relative = format!("{code}-图片/图片{i:03}.{}", safe_part(ext)?);
                body = body.replace(&format!("almanac-images-{id}/{name}"), &relative);
                if changed("文档") {
                    m.put(
                        dir.join(relative),
                        image.get_ref(1).map_err(error)?.as_bytes().map_err(error)?,
                    )?;
                }
            }
            m.put(file, body.as_bytes())?;
        }
    }
    let mut used = std::collections::HashSet::new();
    for (kind, sql) in [
        ("附件", "SELECT CASE r.kind WHEN 'task' THEN '任务' WHEN 'requirement' THEN '需求' WHEN 'invoice' THEN '发票' ELSE '附件' END,coalesce(p.payload->>'title',CASE WHEN r.kind='invoice' THEN nullif(r.payload->>'project','') END),r.payload->>'title',b.code,f.name,f.data FROM files f JOIN records r ON r.id=f.owner JOIN business_numbers b ON b.entity=r.id AND b.prefix IN ('TA','RE','IN','PR','ZD') LEFT JOIN records p ON p.id=r.payload->>'project' ORDER BY f.rowid"),
        ("原型", "SELECT '原型',p.payload->>'title',r.name,b.code,f.path,f.data FROM prototype_files f JOIN prototypes r ON r.id=f.prototype JOIN business_numbers b ON b.entity=r.id AND b.prefix='YX' LEFT JOIN records p ON p.id=r.project"),
        ("原型","SELECT '原型',p.payload->>'title',r.name,b.code,f.path,f.data FROM document_prototype_files f JOIN documents r ON r.id=f.document JOIN business_numbers b ON b.entity=r.id AND b.prefix=CASE WHEN EXISTS(SELECT 1 FROM meeting_notes WHERE document=r.id) THEN 'ME' ELSE 'DO' END LEFT JOIN document_groups g ON g.document=r.id LEFT JOIN records p ON p.id=g.project"),
    ] {
        if !changed(kind) {continue;}
        let mut stmt=db.prepare(sql).map_err(error)?;
        let mut rows=stmt.query([]).map_err(error)?;
        while let Some(row)=rows.next().map_err(error)? {
            let clean=|i|->Result<String>{
                let value=row.get::<_,Option<String>>(i).map_err(error)?.unwrap_or_else(||"未分组".into());
                Ok(crate::documents::markdown_copy_name(&format!("{value}.md")).strip_suffix(".md").unwrap().to_owned())
            };
            let module:String=row.get(0).map_err(error)?;
            let code:String=row.get(3).map_err(error)?;
            let name:String=row.get(4).map_err(error)?;
            let dir=PathBuf::from(module).join(safe_part(&clean(1)?)?).join(format!("{} ({})",clean(2)?,safe_part(&code)?));
            let mut path=dir.clone();
            if kind=="原型" {
                for part in name.split('/') {path.push(safe_part(part)?);}
                if !used.insert(path.to_string_lossy().to_lowercase()){return Err("原型资源路径大小写冲突".into());}
            }else{
                let (stem,ext)=name.rsplit_once('.').map_or((name.as_str(),String::new()),|(s,e)|(s,format!(".{e}")));
                let stem=crate::documents::markdown_copy_name(&format!("{stem}.md"));
                let stem=stem.strip_suffix(".md").unwrap();
                let ext=ext.replace(['<','>',':','"','/','\\','|','?','*'],"_");
                path=dir.join(format!("{stem}{ext}"));
                let mut n=2;
                while !used.insert(path.to_string_lossy().to_lowercase()) {path=dir.join(format!("{stem} ({n}){ext}")); n+=1;}
            }
            m.put(path,row.get_ref(5).map_err(error)?.as_bytes().map_err(error)?)?;
        }
    }
    for (relative, hash) in m.old {
        let Some(kind) = relative.iter().next().and_then(|v| v.to_str()) else {
            continue;
        };
        if !matches!(kind, "附件" | "文档" | "原型" | "任务" | "需求" | "发票") {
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
    for dir in [
        "数据库",
        "任务",
        "需求",
        "发票",
        "附件",
        "文档/会议纪要",
        "文档/PRD",
        "原型",
    ] {
        directory(base, Path::new(dir))?;
    }
    Ok(())
}
fn copy_local(from: &Path, to: &Path) -> Result<()> {
    let backup = from.join("before-restore.sqlite");
    let src = if regular(&backup)? { backup } else { from.join("before-restore.engsqlite") };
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
pub fn verify(db: &Connection) -> Result<()> {
    let valid:bool=db.query_row("SELECT (SELECT integrity_check FROM pragma_integrity_check LIMIT 1)='ok' AND NOT EXISTS(SELECT 1 FROM pragma_foreign_key_check)",[],|r|r.get(0)).map_err(error)?;
    if !valid {
        return Err("数据库或关联校验未通过".into());
    }
    Ok(())
}
// Compare all existing business rows, including attachment bytes. Only the
// display code in record JSON is allowed to change during this upgrade.
fn fingerprint(db: &Connection) -> Result<String> {
    let mut hash = Sha256::new();
    for table in [
        "records",
        "files",
        "preferences",
        "documents",
        "document_groups",
        "meeting_notes",
        "document_assets",
        "document_prototype_files",
        "prototypes",
        "prototype_files",
    ] {
        let exists: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?)",
                [table],
                |r| r.get(0),
            )
            .map_err(error)?;
        if !exists {
            continue;
        }
        let columns = if table == "records" {
            "id,kind,json_remove(payload,'$.code'),source"
        } else {
            "*"
        };
        let mut stmt = db
            .prepare(&format!("SELECT {columns} FROM {table} ORDER BY rowid"))
            .map_err(error)?;
        let count = stmt.column_count();
        let mut rows = stmt.query([]).map_err(error)?;
        while let Some(row) = rows.next().map_err(error)? {
            hash.update(table.as_bytes());
            for i in 0..count {
                use rusqlite::types::ValueRef::*;
                match row.get_ref(i).map_err(error)? {
                    Null => hash.update([0]),
                    Integer(n) => hash.update(n.to_le_bytes()),
                    Real(n) => hash.update(n.to_le_bytes()),
                    Text(v) | Blob(v) => {
                        hash.update(v.len().to_le_bytes());
                        hash.update(v);
                    }
                }
            }
        }
    }
    Ok(format!("{:x}", hash.finalize()))
}

fn upgrade(legacy: &Path, path: &Path, archive: bool) -> Result<()> {
    let parent = path.parent().ok_or("数据库目录无效")?;
    let stage = tempfile::tempdir_in(parent).map_err(error)?;
    let candidate = stage.path().join("业务数据.sqlite");
    let backup = parent.join("升级前备份.sqlite");
    if archive && regular(&backup)? {
        return Err("已有升级前备份，请先核对并移走".into());
    }
    crate::data_location::migrate_legacy(legacy, &candidate)?;
    let before = {
        let db = Connection::open(&candidate).map_err(error)?;
        verify(&db)?;
        fingerprint(&db)?
    };
    {
        let migrated = Store::open(candidate.clone())?;
        let db = &migrated.db;
        verify(db)?;
        if fingerprint(db)? != before {
            return Err("迁移前后记录、关联或附件不一致，已停止升级".into());
        }
        let report:String=db.query_row("SELECT json_object('说明','缺少创建时间的历史记录按迁移月份编号','迁移前后业务内容校验',?1,'记录数',(SELECT count(*) FROM records),'附件数',(SELECT count(*) FROM files),'文档关联数',(SELECT count(*) FROM document_groups),'编号映射',json_group_array(json_object('ID',entity,'原编号',legacy,'编号',code))) FROM business_numbers",[&before],|r|r.get(0)).map_err(error)?;
        atomic(&parent.join("迁移核对.json"), report.as_bytes())?;
        db.execute_batch("PRAGMA journal_mode=DELETE;")
            .map_err(error)?;
    }
    // SQLite backup retains committed WAL data. Keep the source as the backup
    // after a clean checkpoint, never replace a second database.
    if archive {
        let db = Connection::open(legacy).map_err(error)?;
        db.busy_timeout(std::time::Duration::from_secs(2))
            .map_err(error)?;
        let mode: String = db
            .query_row("PRAGMA journal_mode=DELETE", [], |r| r.get(0))
            .map_err(error)?;
        if mode != "delete" || fingerprint(&db)? != before {
            return Err("升级期间旧库仍在使用，请关闭旧版后重试".into());
        }
    }
    crate::data_location::migrate_legacy(&candidate, path)?;
    if archive {
        if let Err(e) = fs::rename(legacy, &backup) {
            return Err(format!("旧库归档失败，两个数据库均已保留：{e}"));
        }
    }
    Ok(())
}

// MCP must never migrate a library or choose between competing databases.
pub fn mcp_database(base: &Path) -> Result<PathBuf> {
    let path = base.join(DATABASE);
    let current = regular(&path)?;
    if regular(&base.join(PREVIOUS_DATABASE))? || regular(&base.join("数据库/almanac.sqlite"))? {
        return Err(if current {
            "新旧数据库同时存在，请先核对并移走旧库".into()
        } else {
            "请先启动新版 EngDesign 完成资料库升级，再连接 MCP".into()
        });
    }
    if !current {
        return Err("找不到资料库数据库，请检查保存位置".into());
    }
    Ok(path)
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
    if configured
        && !regular(&base.join(DATABASE))?
        && !regular(&base.join(PREVIOUS_DATABASE))?
        && !regular(&base.join("数据库/almanac.sqlite"))?
    {
        return Err("保存位置不可用，请重新连接数据盘后再启动".into());
    }
    fs::create_dir_all(&base).map_err(error)?;
    let base = base.canonicalize().map_err(error)?;
    prepare(&base)?;
    let path = base.join(DATABASE);
    let previous = base.join(PREVIOUS_DATABASE);
    let legacy = base.join("数据库/almanac.sqlite");
    if regular(&previous)? {
        if regular(&path)? || regular(&legacy)? {
            return Err("新旧数据库同时存在，请先核对并移走旧库".into());
        }
        // Cleanly checkpoint the existing SQLite file before changing its name.
        // Never rename a live WAL database or overwrite a destination.
        let db = Connection::open(&previous).map_err(error)?;
        db.busy_timeout(std::time::Duration::from_secs(2)).map_err(error)?;
        verify(&db)?;
        let mode: String = db.query_row("PRAGMA journal_mode=DELETE", [], |r| r.get(0)).map_err(error)?;
        if mode != "delete" {
            return Err("旧数据库正在使用，请关闭旧版后重试".into());
        }
        drop(db);
        // Hard-link then unlink provides no-clobber semantics within the same directory.
        fs::hard_link(&previous, &path).map_err(error)?;
        fs::remove_file(&previous).map_err(error)?;
    } else if regular(&legacy)? {
        if regular(&path)? {
            return Err("新旧数据库同时存在，请先核对并移走旧库".into());
        }
        upgrade(&legacy, &path, true)?;
    } else if !configured && !regular(&path)? {
        copy_local(config, path.parent().unwrap())?;
        let source = config.join(DATABASE_NAME);
        if regular(&source)? {
            upgrade(&source, &path, false)?;
        }
    }
    let mut store = Store::open(path)?;
    store.config_dir = config.to_owned();
    if !configured {
        atomic(
            &config.join("library.json"),
            &serde_json::to_vec(&base).map_err(error)?,
        )?;
    }
    if let Err(e) = crate::prototypes::migrate_previews(&store.db, store.path.parent().unwrap()) {
        store.mirror_warning = Some(e);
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
    for name in [
        "任务",
        "需求",
        "发票",
        "附件",
        "文档",
        "原型",
        INDEX,
        "数据库",
    ] {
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
    fn migration_recovers_committed_wal_and_preserves_external_edits_on_reopen() {
        let temp = tempfile::tempdir().unwrap();
        let config = temp.path().join("config");
        let base = temp.path().join("data");
        fs::create_dir_all(&base).unwrap();
        prepare(&base).unwrap();
        let old_path = base.join(PREVIOUS_DATABASE);
        // Snapshot an idle writer with committed rows still in WAL, as after abrupt exit.
        let old = Store::open(temp.path().join("source/db/old.sqlite")).unwrap();
        old.db.execute_batch("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA wal_autocheckpoint=0;").unwrap();
        old.db.execute("INSERT INTO documents(id,name,markdown) VALUES('d','稿件.md','已提交')", []).unwrap();
        fs::copy(&old.path, &old_path).unwrap();
        fs::copy(old.path.with_extension("sqlite-wal"), old_path.with_extension("engsqlite-wal")).unwrap();
        drop(old);
        let relative = PathBuf::from("文档/PRD/未分组/稿件.engmd");
        let external = base.join(&relative);
        fs::create_dir_all(external.parent().unwrap()).unwrap();
        fs::write(&external, "外部修改").unwrap();
        let manifest = Manifest::from([(relative, digest("已提交".as_bytes()))]);
        atomic(&base.join(INDEX), &serde_json::to_vec(&manifest).unwrap()).unwrap();
        for _ in 0..3 {
            let store = start(&config, base.clone()).unwrap();
            verify(&store.db).unwrap();
            assert!(store.mirror_warning.is_none());
            assert_eq!(fs::read_to_string(&external).unwrap(), "外部修改");
            assert_eq!(fs::read_to_string(external.with_extension("md")).unwrap(), "已提交");
            assert!(!old_path.exists());
            assert!(!old_path.with_extension("engsqlite-wal").exists());
        }
    }

    #[test]
    fn mcp_refuses_missing_unmigrated_and_ambiguous_databases() {
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path();
        assert!(mcp_database(base).is_err());
        prepare(base).unwrap();
        let previous = base.join(PREVIOUS_DATABASE);
        fs::write(&previous, b"old").unwrap();
        assert!(mcp_database(base).unwrap_err().contains("升级"));
        let path = base.join(DATABASE);
        assert!(!path.exists());
        fs::write(&path, b"new").unwrap();
        assert!(mcp_database(base).unwrap_err().contains("同时存在"));
        assert!(start(&base.join("config"), base.to_owned()).is_err());
        assert_eq!(fs::read(&previous).unwrap(), b"old");
        assert_eq!(fs::read(&path).unwrap(), b"new");
        fs::remove_file(previous).unwrap();
        assert_eq!(mcp_database(base).unwrap(), path);
        fs::write(base.join("数据库/almanac.sqlite"), b"legacy").unwrap();
        assert!(mcp_database(base).is_err());
    }

    #[test]
    fn arbitrary_attachment_formats_round_trip_without_suffix_or_byte_changes() {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path().join("data");
        let config = tmp.path().join("config");
        let mut store = start(&config, base.clone()).unwrap();
        let fixtures = [
            ("drawing.dwg", b"DWG arbitrary bytes".as_slice()),
            ("file.engine", b"raw".as_slice()),
            ("model.engstep", b"STEP arbitrary bytes".as_slice()),
            ("dataset.custom42", b"\x00\xff\x01".as_slice()),
            ("archive.tar.bz2", b"BZh example".as_slice()),
            ("ordinary.PNG", b"\x89PNG\r\n\x1a\nfixture".as_slice()),
        ];
        let mut paths = Vec::new();
        for (source, bytes) in fixtures {
            let path = tmp.path().join(source);
            fs::write(&path, bytes).unwrap();
            paths.push(path);
        }
        let id = store.save(crate::store::Save {
            id: None,
            kind: "task".into(),
            fields: serde_json::json!({"title":"任意附件"}),
            added_files: paths,
            removed_files: vec![],
        }).unwrap();
        refresh(&store, false).unwrap();
        let folder = fs::read_dir(base.join("任务/未分组")).unwrap()
            .next().unwrap().unwrap().path();
        for (source, bytes) in fixtures {
            let stored = folder.join(source);
            assert_eq!(fs::read(&stored).unwrap(), bytes);
            let imported = crate::store::read_file(&stored, false).unwrap();
            assert_eq!(imported.name, source);
            assert_eq!(imported.data, bytes);
            let from_db: Vec<u8> = store.db.query_row(
                "SELECT data FROM files WHERE owner=?1 AND name=?2",
                params![id, imported.name], |row| row.get(0)).unwrap();
            assert_eq!(from_db, bytes);
        }
        assert_eq!(fs::read_dir(folder).unwrap().count(), fixtures.len());
    }

    #[test]
    fn managed_storage_migrates_and_preserves_markdown_and_png_bytes() {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path().join("data");
        let config = tmp.path().join("config");
        let previous = base.join(PREVIOUS_DATABASE);
        let markdown = "# 新建文档\n\n原始内容";
        let png = b"\x89PNG\r\n\x1a\nexample";
        let source = tmp.path().join("upload.PNG");
        fs::write(&source, png).unwrap();
        let imported = crate::store::read_file(&source, true).unwrap();
        let old = Store::open(previous.clone()).unwrap();
        old.db.execute("INSERT INTO documents(id,name,markdown) VALUES('d','说明.md',?1)", [markdown]).unwrap();
        old.db.execute("INSERT INTO document_assets(document,name,data) VALUES('d',?1,?2)", params![imported.name, imported.data]).unwrap();
        refresh(&old, true).unwrap();
        let dir = base.join("文档/PRD/未分组");
        let doc = dir.join("说明.md");
        let legacy_doc = dir.join("说明.engmd");
        fs::rename(&doc, &legacy_doc).unwrap();
        let mut manifest: Manifest = serde_json::from_slice(&fs::read(base.join(INDEX)).unwrap()).unwrap();
        let hash = manifest.remove(doc.strip_prefix(&base).unwrap()).unwrap();
        manifest.insert(legacy_doc.strip_prefix(&base).unwrap().to_owned(), hash);
        atomic(&base.join(INDEX), &serde_json::to_vec(&manifest).unwrap()).unwrap();
        drop(old);

        let store = start(&config, base.clone()).unwrap();
        assert_eq!(store.path, base.canonicalize().unwrap().join(DATABASE));
        assert!(!previous.exists());
        assert!(!dir.join("说明.engmd").exists());
        assert_eq!(fs::read_to_string(dir.join("说明.md")).unwrap(), markdown);
        let image_dir = fs::read_dir(&dir).unwrap().filter_map(|e| e.ok()).find(|e| e.path().is_dir()).unwrap().path();
        assert_eq!(fs::read(image_dir.join("图片001.PNG")).unwrap(), png);
        assert!(!image_dir.join("图片001.engpng").exists());
        assert_eq!(fs::read(&source).unwrap(), png);
        let stored: Vec<u8> = store.db.query_row("SELECT data FROM document_assets WHERE document='d'", [], |r| r.get(0)).unwrap();
        assert_eq!(stored, png);
        store.db.execute("INSERT INTO documents(id,name,markdown) VALUES('new','新文档.md','new text\n![](almanac-images-new/new.png)')", []).unwrap();
        let upload = tmp.path().join("new.png");
        fs::write(&upload, png).unwrap();
        let imported = crate::store::read_file(&upload, true).unwrap();
        assert_eq!(imported.name, "new.png");
        store.db.execute("INSERT INTO document_assets(document,name,data) VALUES('new',?1,?2)", params![imported.name, imported.data]).unwrap();
        refresh(&store, false).unwrap();
        let code: String = store.db.query_row("SELECT code FROM business_numbers WHERE entity='new' AND prefix='DO'", [], |r| r.get(0)).unwrap();
        let standard_relative = format!("{code}-图片/图片001.png");
        let image = dir.join(&standard_relative);
        assert_eq!(fs::read(&image).unwrap(), png);
        assert_eq!(fs::read_to_string(dir.join("新文档.md")).unwrap(), format!("new text\n![]({standard_relative})"));

        // Simulate the preceding development version's mapped image plus manifest.
        let previous_image = image.with_extension("engpng");
        fs::rename(&image, &previous_image).unwrap();
        let mut index: Manifest = serde_json::from_slice(&fs::read(base.join(INDEX)).unwrap()).unwrap();
        let image_key = image.strip_prefix(&base).unwrap();
        let hash = index.remove(image_key).unwrap();
        index.insert(previous_image.strip_prefix(&base).unwrap().to_owned(), hash);
        atomic(&base.join(INDEX), &serde_json::to_vec(&index).unwrap()).unwrap();
        drop(store);

        let _reopened = start(&config, base).unwrap();
        assert_eq!(fs::read(&image).unwrap(), png);
        assert!(!previous_image.exists());
    }

    #[test]
    fn upgrade_preserves_relations_and_blocks_ambiguous_sources() {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path().join("data");
        let config = tmp.path().join("config");
        let path = base.join("数据库/almanac.sqlite");
        let old = Store::open(path.clone()).unwrap();
        drop(old);
        let raw = Connection::open(&path).unwrap();
        raw.execute_batch(r#"DROP TABLE business_numbers;
        INSERT INTO records VALUES('project','project','{"title":"示例","code":"PJ-0"}',NULL);
        INSERT INTO records VALUES('req','requirement','{"title":"需求","project":"project","version":"V1"}',NULL);
        INSERT INTO records VALUES('task','task','{"title":"开发","project":"project"}','req');
        INSERT INTO files VALUES('a','task','报价.pdf',0,x'01'),('b','task','报价.pdf',0,x'02');"#).unwrap();
        drop(raw);
        let next = start(&config, base.clone()).unwrap();
        assert_eq!(next.workspace_record("task").unwrap()["source"], "req");
        assert!(next.workspace_record("project").unwrap()["fields"]["code"]
            .as_str()
            .unwrap()
            .starts_with("PR"));
        assert!(base.join("数据库/升级前备份.sqlite").is_file());
        assert!(fs::read_to_string(base.join("数据库/迁移核对.json"))
            .unwrap()
            .contains("PJ-0"));
        let folder = fs::read_dir(base.join("任务/示例"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        assert_eq!(fs::read(folder.join("报价 (2).pdf")).unwrap(), [2]);
        drop(next);
        fs::copy(base.join("数据库/升级前备份.sqlite"), path).unwrap();
        assert!(start(&config, base).err().unwrap().contains("同时存在"));
    }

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
        ] {
            assert_eq!(fs::read_to_string(target.join(file)).unwrap(), contents);
        }
        for (base, owner, file) in [
            ("附件/未分组", "新名称 (PR", "test.txt"),
            ("原型/未分组", "界面 (YX", "assets/main.js"),
        ] {
            let dir = fs::read_dir(target.join(base))
                .unwrap()
                .next()
                .unwrap()
                .unwrap()
                .path();
            assert!(dir
                .file_name()
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with(owner));
            assert_eq!(fs::read(dir.join(file)).unwrap(), b"AB");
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
