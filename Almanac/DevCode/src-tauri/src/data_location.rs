use crate::store::{error, Result};
use rusqlite::{Connection, OpenFlags, MAIN_DB};
use std::{fs, path::Path};

pub const DATABASE_NAME: &str = "almanac.sqlite";

fn file_present(path: &Path) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_file() => Ok(true),
        Ok(_) => Err("数据文件不是普通文件；为保护原数据，已停止打开。".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(error(e)),
    }
}

/// Snapshot the legacy SQLite database (including committed WAL and BLOBs) into
/// the new directory. Never delete the old DB or replace an existing new DB.
pub fn migrate_legacy(legacy: &Path, destination: &Path) -> Result<()> {
    if file_present(destination)? || !file_present(legacy)? {
        return Ok(());
    }
    let parent = destination.parent().ok_or("数据目录无效")?;
    let source =
        Connection::open_with_flags(legacy, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(error)?;
    source
        .busy_timeout(std::time::Duration::from_secs(2))
        .map_err(error)?;
    let temp = tempfile::NamedTempFile::new_in(parent).map_err(error)?;
    source.backup(MAIN_DB, temp.path(), None).map_err(error)?;
    let check = Connection::open_with_flags(temp.path(), OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(error)?;
    let valid: String = check
        .query_row("PRAGMA quick_check(1)", [], |row| row.get(0))
        .map_err(error)?;
    let has_records: bool = check
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='records')",
            [],
            |row| row.get(0),
        )
        .map_err(error)?;
    if valid != "ok" || !has_records {
        return Err("旧数据库校验未通过，未替换任何数据。".into());
    }
    drop(check);
    temp.as_file().sync_all().map_err(error)?;
    match temp.persist_noclobber(destination) {
        Ok(_) => Ok(()),
        Err(e)
            if e.error.kind() == std::io::ErrorKind::AlreadyExists
                && file_present(destination)? =>
        {
            Ok(())
        }
        Err(e) => Err(error(e.error)),
    }
}

#[cfg(any(test, target_os = "windows"))]
fn permitted_drive(drive: u8, system_drive: u8) -> bool {
    drive.is_ascii_alphabetic()
        && !drive.eq_ignore_ascii_case(&b'C')
        && !drive.eq_ignore_ascii_case(&system_drive)
}

#[cfg(target_os = "windows")]
pub fn windows_directory(executable: &Path, system_root: &Path) -> Result<std::path::PathBuf> {
    use std::path::{Component, Prefix};
    fn drive_letter(path: &Path) -> Option<u8> {
        match path.components().next() {
            Some(Component::Prefix(p)) => match p.kind() {
                Prefix::Disk(d) | Prefix::VerbatimDisk(d) => Some(d),
                _ => None,
            },
            _ => None,
        }
    }
    let system_drive = drive_letter(system_root).unwrap_or(b'C');
    let same_drive_allowed = |path: &Path| {
        drive_letter(path)
        .filter(|&d| permitted_drive(d, system_drive))
        .ok_or("请把 EngDesign 安装或解压到非 C 盘、非系统盘的可写本地文件夹。数据库和附件不会写入系统盘。")
    };
    let executable = executable.canonicalize().map_err(error)?;
    let program = executable.parent().ok_or("软件目录无效")?;
    let program_drive = same_drive_allowed(program)?;
    let destination = program.join("data");
    match fs::create_dir(&destination) {
        Ok(()) => (),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
        Err(e) => {
            return Err(format!(
                "无法在软件目录内写入 data 文件夹，请换到可写目录：{e}"
            ))
        }
    }
    let destination = destination.canonicalize().map_err(error)?;
    if !destination.is_dir()
        || same_drive_allowed(&destination)? != program_drive
        || destination.parent() != Some(program)
    {
        return Err("data 必须是软件目录下的本地文件夹，不能重定向到其他位置。".into());
    }
    // Do not open a database or SQLite sidecar redirected elsewhere.
    for name in [
        DATABASE_NAME,
        "almanac.sqlite-wal",
        "almanac.sqlite-shm",
        "almanac.sqlite-journal",
    ] {
        file_present(&destination.join(name))?;
    }
    Ok(destination)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn excludes_c_and_the_actual_system_drive() {
        assert!(permitted_drive(b'd', b'C'));
        assert!(!permitted_drive(b'c', b'E'));
        assert!(!permitted_drive(b'e', b'E'));
        assert!(!permitted_drive(b'?', b'C'));
    }

    #[test]
    fn migration_keeps_attachments_and_source_wal_and_does_not_overwrite() {
        let tmp = tempfile::tempdir().unwrap();
        let old = tmp.path().join("old.sqlite");
        let new = tmp.path().join(DATABASE_NAME);
        let db = Connection::open(&old).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE records(x); CREATE TABLE files(data BLOB); INSERT INTO files VALUES(X'00FF10');").unwrap();
        assert!(tmp.path().join("old.sqlite-wal").is_file());
        migrate_legacy(&old, &new).unwrap();
        let copied = Connection::open(&new).unwrap();
        let blob: Vec<u8> = copied
            .query_row("SELECT data FROM files", [], |row| row.get(0))
            .unwrap();
        assert_eq!(blob, [0, 255, 16]);
        db.execute("DELETE FROM files", []).unwrap();
        migrate_legacy(&old, &new).unwrap();
        assert_eq!(
            copied
                .query_row("SELECT count(*) FROM files", [], |row| row.get::<_, i32>(0))
                .unwrap(),
            1
        );
        assert!(old.is_file());
    }

    #[test]
    fn invalid_source_does_not_leave_an_empty_destination() {
        let tmp = tempfile::tempdir().unwrap();
        let old = tmp.path().join("old.sqlite");
        let new = tmp.path().join(DATABASE_NAME);
        fs::write(&old, "not a database").unwrap();
        assert!(migrate_legacy(&old, &new).is_err());
        assert!(!new.exists());
        assert!(old.is_file());
    }
}
