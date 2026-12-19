// Build a portable tree from a frozen copy only. The user's folder is never staged.
use crate::{error, library, Result, Store};
use rusqlite::{params, Connection};
use std::{collections::BTreeMap, fs, path::Path};

pub const DB: &str = "数据库/业务数据.sqlite";
pub const LIST: &str = "文件校验.json";
pub type Files = BTreeMap<String, String>;
const BLOBS: [(&str, &str, &str); 4] = [
    ("files", "id", "name"),
    ("prototype_files", "prototype", "path"),
    ("document_assets", "document", "name"),
    ("document_prototype_files", "document", "path"),
];

pub fn pack(base: &Path) -> Result<Files> {
    let store = Store::open(base.join(DB))?;
    library::verify(&store.db)?;
    library::refresh(&store, true)?;
    let raw: Files = serde_json::from_slice(&fs::read(base.join(library::INDEX)).map_err(error)?)
        .map_err(error)?;
    let mut files = Files::new();
    for (path, hash) in raw {
        files.insert(path.replace('\\', "/"), hash);
    }
    let hashes: std::collections::HashSet<_> = files.values().collect();
    let db = store.db;
    db.execute_batch("CREATE TABLE package_assets(source TEXT,owner TEXT,name TEXT,digest TEXT,PRIMARY KEY(source,owner,name));").map_err(error)?;
    let tx = db.unchecked_transaction().map_err(error)?;
    for (table, key, name) in BLOBS {
        let mut stmt = tx
            .prepare(&format!("SELECT {key},{name},data FROM {table}"))
            .map_err(error)?;
        let mut rows = stmt.query([]).map_err(error)?;
        while let Some(row) = rows.next().map_err(error)? {
            let hash = library::digest(row.get_ref(2).map_err(error)?.as_bytes().map_err(error)?);
            if !hashes.contains(&hash) {
                return Err("附件未完整写入临时目录".into());
            }
            tx.execute(
                "INSERT INTO package_assets VALUES(?,?,?,?)",
                params![
                    table,
                    row.get::<_, String>(0).map_err(error)?,
                    row.get::<_, String>(1).map_err(error)?,
                    hash
                ],
            )
            .map_err(error)?;
        }
        drop(rows);
        drop(stmt);
        tx.execute(&format!("UPDATE {table} SET data=x''"), [])
            .map_err(error)?;
    }
    tx.commit().map_err(error)?;
    db.execute_batch("PRAGMA journal_mode=DELETE; VACUUM;")
        .map_err(error)?;
    drop(db);
    files.insert(
        DB.into(),
        library::digest(&fs::read(base.join(DB)).map_err(error)?),
    );
    let manifest = serde_json::to_vec_pretty(&files).map_err(error)?;
    fs::write(base.join(LIST), &manifest).map_err(error)?;
    files.insert(LIST.into(), library::digest(&manifest));
    Ok(files)
}

pub fn unpack(db_path: &Path, objects: &Path) -> Result<()> {
    let db = Connection::open(db_path).map_err(error)?;
    let tx = db.unchecked_transaction().map_err(error)?;
    let mut count = 0;
    for (table, key, name) in BLOBS {
        let mut stmt = tx
            .prepare("SELECT owner,name,digest FROM package_assets WHERE source=?")
            .map_err(error)?;
        let mut rows = stmt.query([table]).map_err(error)?;
        while let Some(row) = rows.next().map_err(error)? {
            let hash: String = row.get(2).map_err(error)?;
            if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err("资源摘要无效".into());
            }
            let data = fs::read(objects.join(&hash)).map_err(error)?;
            if library::digest(&data) != hash {
                return Err("资源校验失败".into());
            }
            count += tx
                .execute(
                    &format!("UPDATE {table} SET data=? WHERE {key}=? AND {name}=?"),
                    params![
                        data,
                        row.get::<_, String>(0).map_err(error)?,
                        row.get::<_, String>(1).map_err(error)?
                    ],
                )
                .map_err(error)?;
        }
    }
    let total:usize=tx.query_row("SELECT (SELECT count(*) FROM files)+(SELECT count(*) FROM prototype_files)+(SELECT count(*) FROM document_assets)+(SELECT count(*) FROM document_prototype_files)",[],|r|r.get(0)).map_err(error)?;
    if count != total {
        return Err("快照附件关联不完整".into());
    }
    tx.execute_batch("DROP TABLE package_assets;")
        .map_err(error)?;
    tx.commit().map_err(error)?;
    library::verify(&db)
}
