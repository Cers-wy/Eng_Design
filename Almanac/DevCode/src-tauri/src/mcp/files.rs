// Local stdio clients receive a standard-name copy, not encoded bytes in the
// model context. All reads are scoped by the existing project/document grant.
use super::{field, Scope};
use crate::{documents, error, file_formats, library, Result};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json::{json, Value};
use std::{fs, io::Write, path::Path};

const MAX_FILE: u64 = 32 * 1024 * 1024;
const MAX_SESSION: u64 = 256 * 1024 * 1024;
const MAX_EXPORTS: usize = 128;

#[derive(Default)]
pub(super) struct Exports {
    root: Option<tempfile::TempDir>,
    bytes: u64,
    count: usize,
}

impl Exports {
    fn stage(&mut self, size: u64) -> Result<tempfile::TempDir> {
        if self.count >= MAX_EXPORTS || size > MAX_SESSION.saturating_sub(self.bytes) {
            return Err("本次 MCP 会话的文件副本已达上限，请刷新连接后继续".into());
        }
        if self.root.is_none() {
            self.root = Some(
                tempfile::Builder::new()
                    .prefix("EngDesign-MCP-")
                    .tempdir()
                    .map_err(error)?,
            );
        }
        tempfile::Builder::new()
            .prefix("file-")
            .tempdir_in(self.root.as_ref().unwrap().path())
            .map_err(error)
    }

    fn finish(
        &mut self,
        folder: tempfile::TempDir,
        size: u64,
        mut meta: Value,
        path: &Path,
    ) -> Result<Value> {
        let uri = tauri::Url::from_file_path(path).map_err(|_| "无法生成文件地址")?;
        meta["path"] = json!(path);
        meta["uri"] = json!(uri.as_str());
        meta["delivery"] = json!("local-file");
        meta["lifetime"] = json!("MCP process");
        self.bytes += size;
        self.count += 1;
        // Retained inside the process-owned TempDir. Removed when the server exits.
        let _ = folder.keep();
        Ok(meta)
    }

    fn file(&mut self, id: &str, raw: &str, data: &[u8], category: &str) -> Result<Value> {
        if data.len() as u64 > MAX_FILE {
            return Err("文件超过 32 MB 的单文件读取上限".into());
        }
        let mut meta = metadata(id, raw, data.len() as u64, category)?;
        let folder = self.stage(data.len() as u64)?;
        let path = folder.path().join(field(&meta, "name")?);
        fs::File::create_new(&path)
            .map_err(error)?
            .write_all(data)
            .map_err(error)?;
        meta["sha256"] = json!(library::digest(data));
        self.finish(folder, data.len() as u64, meta, &path)
    }

    fn markdown(
        &mut self,
        db: &Connection,
        owner: &str,
        filename: &str,
        markdown_size: u64,
    ) -> Result<Value> {
        // Budget conservatively before copying BLOBs; the helper copies only
        // referenced images, with ordinary PNG/JPEG/etc suffixes.
        let image_size: u64 = db
            .query_row(
                "SELECT coalesce(sum(length(data)),0) FROM document_assets WHERE document=?1",
                [owner],
                |r| r.get(0),
            )
            .map_err(error)?;
        let size = image_size.saturating_add(markdown_size);
        let folder = self.stage(size)?;
        documents::write_markdown_copy(db, owner, folder.path())?;
        let path = folder.path().join(filename);
        let bytes = fs::read(&path).map_err(error)?;
        let mut meta = metadata("markdown", filename, bytes.len() as u64, "markdown")?;
        meta["sha256"] = json!(library::digest(&bytes));
        meta["directory"] = json!(folder.path());
        self.finish(folder, size, meta, &path)
    }
}

fn basename(raw: &str) -> Result<String> {
    let tail = raw.rsplit(['/', '\\']).next().unwrap_or("");
    let standard = file_formats::standard_name(tail);
    // Reject unsafe path components rather than opening a user-supplied path.
    if standard.is_empty()
        || standard == "."
        || standard == ".."
        || standard.contains(['/', '\\', ':', '\0'])
        || standard.ends_with([' ', '.'])
    {
        return Err("文件名无效".into());
    }
    // Windows also rejects DOS devices and these characters. Reuse a harmless
    // display-safe basename while keeping the original standard suffix.
    let name: String = standard
        .chars()
        .map(|c| {
            if c.is_control() || "<>\"|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let stem = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    if matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || stem
        .strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"))
        .is_some_and(|n| {
            matches!(
                n,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    {
        return Ok(format!("file-{name}"));
    }
    Ok(name)
}

fn mime(ext: &str) -> &'static str {
    match ext {
        "md" | "markdown" => "text/markdown",
        "txt" | "log" => "text/plain",
        "pdf" => "application/pdf",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "odt" => "application/vnd.oasis.opendocument.text",
        "ods" => "application/vnd.oasis.opendocument.spreadsheet",
        "odp" => "application/vnd.oasis.opendocument.presentation",
        "csv" => "text/csv",
        "json" | "map" => "application/json",
        "xml" => "application/xml",
        "yaml" | "yml" => "application/yaml",
        "html" | "htm" => "text/html",
        "css" => "text/css",
        "js" | "mjs" => "text/javascript",
        "png" => "image/png",
        "jpeg" | "jpg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "heic" => "image/heic",
        "tif" | "tiff" => "image/tiff",
        "zip" => "application/zip",
        "rar" => "application/vnd.rar",
        "7z" => "application/x-7z-compressed",
        "gz" => "application/gzip",
        "tar" => "application/x-tar",
        "sqlite" | "sqlite3" => "application/vnd.sqlite3",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

fn metadata(id: &str, raw: &str, size: u64, category: &str) -> Result<Value> {
    let name = basename(raw)?;
    // The filename has already had exactly one ENG alias removed.
    let ext = Path::new(&name)
        .extension()
        .and_then(|x| x.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mut v = json!({"fileId":id,"name":name,"extension":ext,"mimeType":mime(&ext),"size":size,"category":category});
    if category == "prototype" {
        v["relativePath"] = json!(file_formats::standard_name(raw));
    }
    Ok(v)
}

pub(super) fn document_supports(name: &str) -> bool {
    matches!(name, "list_document_files" | "read_document_file")
}
pub(super) fn record_supports(name: &str) -> bool {
    matches!(name, "list_record_files" | "read_record_file")
}

pub(super) fn register(result: &mut Value, record: bool) {
    let owner = if record { "record" } else { "id" };
    let prefix = if record { "record" } else { "document" };
    for read in [false, true] {
        let name = format!(
            "{}_{prefix}_file{}",
            if read { "read" } else { "list" },
            if read { "" } else { "s" }
        );
        let desc = if read {
            "按 fileId 获取授权范围内文件的标准格式本地副本、MIME 类型和路径。使用本机文件读取工具按原格式打开；不得把临时路径当永久存储。"
        } else if record {
            "列出当前授权项目需求或任务的附件，record 使用 RE/TA 业务编号或稳定 ID。返回标准文件名及 fileId，不读取文件内容。"
        } else {
            "列出授权文档的标准 Markdown、本地图片及关联原型资源。返回标准文件名及 fileId，不读取文件内容。"
        };
        let mut keys = vec![owner];
        if record {
            keys.push("project");
        }
        if read {
            keys.push("fileId");
        }
        let properties: Value = keys
            .iter()
            .map(|key| (key.to_string(), json!({"type":"string","minLength":1})))
            .collect();
        result["tools"].as_array_mut().unwrap().push(json!({"name":name,"description":desc,
            "annotations":{"readOnlyHint":true,"openWorldHint":false},
            "inputSchema":{"type":"object","properties":properties,"required":keys,"additionalProperties":false}}));
    }
}

fn asset_spec(id: &str) -> Result<(&str, &str, &str)> {
    let (category, name) = id.split_once(':').ok_or("无效文件编号")?;
    match category {
        "image" => Ok(("document_assets", "name", name)),
        "prototype" => Ok(("document_prototype_files", "path", name)),
        _ => Err("无效文件编号".into()),
    }
}

pub(super) fn document(s: &Scope, name: &str, a: &Value, exports: &mut Exports) -> Result<Value> {
    let mut db =
        Connection::open_with_flags(&s.path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(error)?;
    let tx = db.transaction().map_err(error)?;
    s.project_name(&tx)?;
    let (owner, code, title, markdown_size): (String, String, String, u64) = tx.query_row(
        "SELECT d.id,b.code,d.name,length(CAST(d.markdown AS BLOB))
         FROM documents d JOIN document_groups g ON g.document=d.id JOIN business_numbers b ON b.entity=d.id
         WHERE g.project=?1 AND b.prefix=?2 AND (?2='ME')=EXISTS(SELECT 1 FROM meeting_notes WHERE document=d.id)
         AND (d.id=?3 OR b.code=?3)",
        params![s.project,s.prefix,field(a,"id")?],
        |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)),
    ).optional().map_err(error)?.ok_or("授权范围内未找到文档")?;
    let filename = documents::markdown_copy_name(&title);
    if name == "list_document_files" {
        let mut list = vec![metadata("markdown", &filename, markdown_size, "markdown")?];
        for (table, column, category) in [
            ("document_assets", "name", "image"),
            ("document_prototype_files", "path", "prototype"),
        ] {
            let mut stmt = tx
                .prepare(&format!(
                    "SELECT {column},length(data) FROM {table} WHERE document=?1 ORDER BY {column}"
                ))
                .map_err(error)?;
            let mut rows = stmt.query([&owner]).map_err(error)?;
            while let Some(row) = rows.next().map_err(error)? {
                let raw: String = row.get(0).map_err(error)?;
                list.push(metadata(
                    &format!("{category}:{raw}"),
                    &raw,
                    row.get(1).map_err(error)?,
                    category,
                )?);
            }
        }
        return Ok(json!({"document":code,"files":list}));
    }
    let id = field(a, "fileId")?;
    if id == "markdown" {
        let mut result = exports.markdown(&tx, &owner, &filename, markdown_size)?;
        result["document"] = json!(code);
        return Ok(result);
    }
    let (table, column, raw) = asset_spec(id)?;
    let sql =
        format!("SELECT data FROM {table} WHERE document=?1 AND {column}=?2 AND length(data)<=?3");
    let mut stmt = tx.prepare(&sql).map_err(error)?;
    let mut rows = stmt.query(params![owner, raw, MAX_FILE]).map_err(error)?;
    let row = rows
        .next()
        .map_err(error)?
        .ok_or("授权文档内未找到文件或文件过大")?;
    let mut result = exports.file(
        id,
        raw,
        row.get_ref(0).map_err(error)?.as_blob().map_err(error)?,
        if table == "document_assets" {
            "image"
        } else {
            "prototype"
        },
    )?;
    result["document"] = json!(code);
    Ok(result)
}

pub(super) fn record(s: &Scope, name: &str, a: &Value, exports: &mut Exports) -> Result<Value> {
    let mut db =
        Connection::open_with_flags(&s.path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(error)?;
    let tx = db.transaction().map_err(error)?;
    s.project_name(&tx)?;
    let (owner, code): (String, String) = tx
        .query_row(
            "SELECT r.id,b.code FROM records r JOIN business_numbers b ON b.entity=r.id
         WHERE r.payload->>'project'=?1 AND (r.id=?2 OR b.code=?2)
         AND ((r.kind='task' AND b.prefix='TA') OR (r.kind='requirement' AND b.prefix='RE'))",
            params![s.project, field(a, "record")?],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(error)?
        .ok_or("授权项目内未找到需求或任务")?;
    if name == "list_record_files" {
        let mut stmt = tx
            .prepare("SELECT id,name,length(data) FROM files WHERE owner=?1 ORDER BY rowid")
            .map_err(error)?;
        let mut rows = stmt.query([&owner]).map_err(error)?;
        let mut list = vec![];
        while let Some(row) = rows.next().map_err(error)? {
            let id: String = row.get(0).map_err(error)?;
            let raw: String = row.get(1).map_err(error)?;
            list.push(metadata(
                &id,
                &raw,
                row.get(2).map_err(error)?,
                "attachment",
            )?);
        }
        return Ok(json!({"record":code,"files":list}));
    }
    let id = field(a, "fileId")?;
    let mut stmt = tx
        .prepare("SELECT name,data FROM files WHERE owner=?1 AND id=?2 AND length(data)<=?3")
        .map_err(error)?;
    let mut rows = stmt.query(params![owner, id, MAX_FILE]).map_err(error)?;
    let row = rows
        .next()
        .map_err(error)?
        .ok_or("授权记录内未找到附件或文件过大")?;
    let raw: String = row.get(0).map_err(error)?;
    let mut result = exports.file(
        id,
        &raw,
        row.get_ref(1).map_err(error)?.as_blob().map_err(error)?,
        "attachment",
    )?;
    result["record"] = json!(code);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_preserves_bytes_and_cleans_up() {
        let mut exports = Exports::default();
        assert!(exports.root.is_none());
        let data = [0, 255, 128, 1, 2, 3];
        let value = exports
            .file("id", "测试.engpng", &data, "attachment")
            .unwrap();
        let path = std::path::PathBuf::from(value["path"].as_str().unwrap());
        assert_eq!(path.file_name().unwrap(), "测试.png");
        assert_eq!(fs::read(&path).unwrap(), data);
        assert_eq!(value["mimeType"], "image/png");
        assert_eq!(value["sha256"], library::digest(&data));
        let root = exports.root.as_ref().unwrap().path().to_owned();
        drop(exports);
        assert!(!root.exists());
        assert!(!path.exists());
    }

    #[test]
    fn unknown_extensions_and_budget_are_safe() {
        assert_eq!(
            metadata("a", "nested/foo.engcustom42", 1, "attachment").unwrap()["name"],
            "foo.custom42"
        );
        assert_eq!(
            metadata("a", "file.engengpdf", 1, "attachment").unwrap()["extension"],
            "engpdf"
        );
        assert_eq!(
            metadata("a", "file.engengpdf", 1, "attachment").unwrap()["mimeType"],
            "application/octet-stream"
        );
        assert_eq!(basename("CON.engtxt").unwrap(), "file-CON.txt");
        assert!(basename("../..").is_err());
        assert!(basename("C:secret.engpdf").is_err());
        let mut exports = Exports {
            bytes: MAX_SESSION,
            ..Default::default()
        };
        assert!(exports.stage(1).is_err());
        assert!(exports.root.is_none());
        exports.count = MAX_EXPORTS;
        assert!(exports.stage(0).is_err());
    }
}
