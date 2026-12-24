use chrono::{Datelike, NaiveDate, TimeDelta};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, Transaction, MAIN_DB};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    fs,
    path::{Path, PathBuf},
};
use uuid::Uuid;

pub type Result<T> = std::result::Result<T, String>;
pub fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

const FILE_LIMIT: u64 = 32 * 1024 * 1024;
const FILES_LIMIT: usize = 50;
const SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS records (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('task','requirement','invoice','project','status','category')),
        payload TEXT NOT NULL, source TEXT REFERENCES records(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS source_idx ON records(source);
    CREATE INDEX IF NOT EXISTS records_kind_idx ON records(kind);
    CREATE TABLE IF NOT EXISTS files (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
        name TEXT NOT NULL, original INTEGER NOT NULL DEFAULT 0, data BLOB NOT NULL
    );
    CREATE INDEX IF NOT EXISTS owner_idx ON files(owner);
    CREATE UNIQUE INDEX IF NOT EXISTS invoice_original ON files(owner) WHERE original = 1;
    CREATE TABLE IF NOT EXISTS preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL);
";

struct SnapshotQuery<'a> {
    scope: &'a str,
    kinds: Option<&'a [&'a str]>,
    date_range: Option<(&'a str, &'a str)>,
    slim_descriptions: bool,
    offset: u32,
}

pub struct Store {
    pub db: Connection,
    pub path: PathBuf,
    pub config_dir: PathBuf,
    pub mirror_warning: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Save {
    pub id: Option<String>,
    pub kind: String,
    pub fields: Value,
    #[serde(default)]
    pub added_files: Vec<PathBuf>,
    #[serde(default)]
    pub removed_files: Vec<String>,
}

#[derive(Serialize)]
pub struct FileInfo {
    id: String,
    name: String,
    original: bool,
    size: i64,
}

pub struct InputFile {
    pub name: String,
    pub data: Vec<u8>,
}

pub fn read_file(path: &Path, printable: bool) -> Result<InputFile> {
    let name = path.file_name().and_then(|name| name.to_str()).ok_or("文件名无效")?.to_owned();
    let meta = fs::metadata(path).map_err(error)?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > FILE_LIMIT {
        return Err("请选择非空且不超过 32 MB 的普通文件".into());
    }
    use std::io::Read;
    let mut data = Vec::new();
    fs::File::open(path)
        .map_err(error)?
        .take(FILE_LIMIT + 1)
        .read_to_end(&mut data)
        .map_err(error)?;
    if data.is_empty() || data.len() as u64 > FILE_LIMIT {
        return Err("文件为空或超过 32 MB".into());
    }
    if printable {
        let suffix = crate::file_formats::extension(path);
        let matches = match suffix.as_str() {
            "pdf" => data.starts_with(b"%PDF-"),
            "png" => data.starts_with(b"\x89PNG\r\n\x1a\n"),
            "jpg" | "jpeg" => data.starts_with(b"\xff\xd8\xff"),
            _ => false,
        };
        if !matches {
            return Err(format!("{name} 不是有效的 PDF、PNG 或 JPEG 文件"));
        }
    }
    Ok(InputFile { name, data })
}

fn insert_file(db: &Connection, owner: &str, file: InputFile, original: bool) -> Result<()> {
    db.execute(
        "INSERT INTO files VALUES (?1,?2,?3,?4,?5)",
        params![
            Uuid::new_v4().to_string(),
            owner,
            file.name,
            original,
            file.data
        ],
    )
    .map_err(error)?;
    Ok(())
}

fn insert_record(
    db: &Connection,
    id: &str,
    kind: &str,
    data: &Value,
    source: Option<&str>,
) -> Result<()> {
    db.execute(
        "INSERT INTO records VALUES (?1,?2,?3,?4)",
        params![id, kind, data.to_string(), source],
    )
    .map_err(error)?;
    Ok(())
}

fn parse(s: String) -> Result<Value> {
    serde_json::from_str(&s).map_err(error)
}

fn contents(db: &Connection, id: &str) -> Result<(String, Value, Option<String>)> {
    let (kind, fields, source) = db
        .query_row(
            "SELECT kind,payload,source FROM records WHERE id=?1",
            [id],
            |row| Ok((row.get(0)?, row.get::<_, String>(1)?, row.get(2)?)),
        )
        .map_err(|_| "该记录已不存在".to_string())?;
    Ok((kind, parse(fields)?, source))
}

fn files(db: &Connection, id: &str) -> Result<Vec<FileInfo>> {
    let mut statement = db.prepare(
        "SELECT id,name,original,length(data) FROM files WHERE owner=?1 ORDER BY original DESC,rowid"
    ).map_err(error)?;
    let rows = statement
        .query_map([id], |row| {
            Ok(FileInfo {
                id: row.get(0)?,
                name: row.get(1)?,
                original: row.get(2)?,
                size: row.get(3)?,
            })
        })
        .map_err(error)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(error)
}

fn text<'a>(fields: &'a Value, key: &str) -> &'a str {
    fields[key].as_str().unwrap_or("")
}

fn dependencies(fields: &Value) -> impl Iterator<Item = &str> {
    fields["dependencies"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
}

fn validate_dependencies(db: &Connection, id: &str, kind: &str, fields: &Value) -> Result<()> {
    let Some(mut upcoming) = fields["dependencies"].as_array().cloned() else {
        return Ok(());
    };
    let mut visited = HashSet::new();
    while let Some(next) = upcoming.pop() {
        let next = next.as_str().ok_or("前置记录无效")?.to_string();
        if next == id {
            return Err("前置记录会形成环形依赖".into());
        }
        if !visited.insert(next.clone()) {
            continue;
        }
        let (previous_kind, previous, _) = contents(db, &next)?;
        if previous_kind != kind {
            return Err("前置记录类型不匹配".into());
        }
        if let Some(more) = previous["dependencies"].as_array() {
            upcoming.extend(more.iter().cloned());
        }
    }
    Ok(())
}

fn disabled(db: &Connection, kind: &str, id: &str) -> Result<bool> {
    db.query_row("SELECT EXISTS(SELECT 1 FROM records WHERE id=?1 AND kind=?2 AND json_extract(payload,'$.enabled')=0)",
        params![id,kind],|row| row.get(0)).map_err(error)
}

fn validate(db: &Connection, id: &str, kind: &str, fields: &Value) -> Result<()> {
    let title = text(fields, "title").trim();
    let max = if kind == "invoice" { 250 } else { 50 };
    if title.is_empty() || title.chars().count() > max {
        return Err(format!("名称不能为空且不得超过 {max} 字"));
    }
    let start = text(fields, "start");
    let end = text(fields, "end");
    if !start.is_empty() && !end.is_empty() && start > end {
        return Err("结束日期不能早于开始日期".into());
    }
    if kind == "requirement" {
        let project = text(fields, "project");
        if project.is_empty() || contents(db, project)?.0 != "project" {
            return Err("请选择所属项目".into());
        }
    }
    if matches!(kind, "task" | "requirement") {
        validate_dependencies(db, id, kind, fields)?;
    }
    if kind == "invoice" {
        for key in ["cents", "taxCents", "netCents"] {
            if !fields[key].is_null()
                && fields[key]
                    .as_i64()
                    .filter(|n| n.unsigned_abs() <= 999_999_999_999)
                    .is_none()
            {
                return Err("发票金额无效".into());
            }
        }
    }
    Ok(())
}

impl Store {
    pub fn open(path: PathBuf) -> Result<Self> {
        fs::create_dir_all(path.parent().ok_or("数据目录无效")?).map_err(error)?;
        let mut db = Connection::open(&path).map_err(error)?;
        db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;")
            .map_err(error)?;
        let version: u32 = db
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .map_err(error)?;
        if version > 1 {
            return Err("数据库来自更高版本的 EngDesign".into());
        }
        if version == 0 {
            let tx = db.transaction().map_err(error)?;
            tx.execute_batch(SCHEMA).map_err(error)?;
            for (kind, records) in [
                (
                    "status",
                    vec![
                        ("todo", "待办"),
                        ("doing", "进行中"),
                        ("week", "本周"),
                        ("done", "已完成"),
                        ("paused", "暂停"),
                    ],
                ),
                (
                    "category",
                    vec![("work", "工作"), ("life", "生活"), ("feature", "需求")],
                ),
            ] {
                for (id, title) in records {
                    insert_record(
                        &tx,
                        id,
                        kind,
                        &json!({"title":title,"note":"","enabled":true}),
                        None,
                    )?;
                }
            }
            tx.pragma_update(None, "application_id", 1095519553)
                .map_err(error)?;
            tx.pragma_update(None, "user_version", 1).map_err(error)?;
            tx.commit().map_err(error)?;
        }
        crate::documents::ensure_tables(&db)?;
        crate::library::schema(&db)?;
        Ok(Self {
            db,
            config_dir: path.parent().unwrap().to_owned(),
            path,
            mirror_warning: None,
        })
    }

    pub fn preference(&self, key: &str) -> Result<Option<Value>> {
        let value = self
            .db
            .query_row("SELECT value FROM preferences WHERE key=?1", [key], |row| {
                row.get::<_, String>(0)
            })
            .optional()
            .map_err(error)?;
        value.map(parse).transpose()
    }

    pub fn set_preference(&self, key: &str, value: Value) -> Result<()> {
        self.db.execute("INSERT INTO preferences VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            params![key,value.to_string()]).map_err(error)?;
        Ok(())
    }

    #[cfg(test)]
    pub fn snapshot(&self) -> Result<Value> {
        self.snapshot_query(SnapshotQuery {
            scope: "test",
            kinds: None,
            date_range: None,
            slim_descriptions: false,
            offset: 0,
        })
    }

    #[cfg(test)]
    pub fn snapshot_scope(&self, scope: &str) -> Result<Value> {
        self.snapshot_page(scope, 0)
    }

    pub fn snapshot_page(&self, scope: &str, offset: u32) -> Result<Value> {
        if matches!(scope, "iteration-plans" | "iteration-codes") {
            let sql = if scope == "iteration-plans" {
                "SELECT CASE WHEN j.type IN ('object','array') THEN j.value ELSE json_quote(j.value) END,count(*) OVER() FROM preferences p,json_each(p.value) j
                 WHERE p.key='projectIterationPlans' ORDER BY j.key LIMIT 20 OFFSET ?1"
            } else {
                "SELECT json_array(entity,code),count(*) OVER() FROM business_numbers
                 WHERE prefix='IT' ORDER BY entity LIMIT 20 OFFSET ?1"
            };
            let mut stmt = self.db.prepare_cached(sql).map_err(error)?;
            let mut rows = stmt.query([offset]).map_err(error)?;
            let mut records = Vec::new();
            let mut total = 0_i64;
            while let Some(row) = rows.next().map_err(error)? {
                records.push(parse(row.get(0).map_err(error)?)?);
                total = row.get(1).map_err(error)?;
            }
            return Ok(json!({"records":records,"total":total}));
        }
        let (base_scope, date_range) = if let Some(rest) = scope.strip_prefix("task-calendar:") {
            let mut parts = rest.split(':');
            match (parts.next(), parts.next(), parts.next()) {
                (Some(start), Some(end), None)
                    if start.len() == 10
                        && end.len() == 10
                        && start <= end
                        && start.bytes().all(|b| b.is_ascii_digit() || b == b'-')
                        && end.bytes().all(|b| b.is_ascii_digit() || b == b'-') =>
                {
                    ("task-calendar", Some((start, end)))
                }
                _ => return Err("不支持的日历日期范围".into()),
            }
        } else {
            (scope, None)
        };
        // Load full rich text only while searching the requirement pool.
        let (base_scope, slim) = match base_scope {
            "req-pool:search" => ("req-pool", false),
            "req-pool-assigned:search" => ("req-pool-assigned", false),
            "req-pool-all:search" => ("req-pool-all", false),
            scope => (scope, true),
        };
        let kinds: &[&str] = match base_scope {
            "home" | "settings" | "tools" | "materials" => &[],
            "task-board" => &["project", "status", "category"],
            lane if lane.starts_with("task-column:") => &["task"],
            "tasks" => &["task"],
            "req-pool" | "req-pool-assigned" | "req-pool-all" => &["requirement"],
            "basic-project" => &["project"],
            "basic-category" => &["category"],
            "basic-status" => &["status"],
            "task-calendar" | "requirements" => {
                &["task", "requirement", "project", "status", "category"]
            }
            "invoices" => &["invoice"],
            "documents" => &["project"],
            "basic" => &["project", "status", "category"],
            _ => return Err("不支持的数据范围".into()),
        };
        let mut data = self.snapshot_query(SnapshotQuery {
            scope: base_scope,
            kinds: Some(kinds),
            date_range,
            slim_descriptions: slim,
            offset,
        })?;
        if base_scope == "task-board" && offset == 0 {
            let counts: String = self
                .db
                .query_row(
                    "SELECT json_group_object(status,n) FROM (
                SELECT coalesce(json_extract(payload,'$.status'),'') status,count(*) n
                FROM records WHERE kind='task' GROUP BY status)",
                    [],
                    |r| r.get(0),
                )
                .map_err(error)?;
            data["columns"] = parse(counts)?;
        } else if base_scope == "invoices" && offset == 0 {
            // Match invoiceRecognitionStatus for legacy invoices marked 待核对.
            data["invoiceTotals"] = self.db.query_row("SELECT
                coalesce(sum(cents) FILTER (WHERE direction<>'进项'),0),
                coalesce(sum(cents) FILTER (WHERE direction='进项'),0),
                count(*) FILTER (WHERE ocr='已识别' OR (ocr='待核对' AND EXISTS (
                    SELECT 1 FROM json_each(payload) WHERE key IN
                    ('number','date','buyer','seller','buyerTax','sellerTax','cents','netCents','taxCents')
                    AND value IS NOT NULL AND value<>'')))
                FROM (SELECT payload,coalesce(json_extract(payload,'$.direction'),'') direction,
                json_extract(payload,'$.cents') cents,json_extract(payload,'$.ocr') ocr
                FROM records WHERE kind='invoice')",[],|r| Ok(json!({
                "out":r.get::<_,f64>(0)?/100.0,"in":r.get::<_,f64>(1)?/100.0,"recognized":r.get::<_,i64>(2)?
            }))).map_err(error)?;
        } else if base_scope == "home" {
            data["overview"] = self.workspace_overview(&data["preferences"])?;
            data["preferences"]
                .as_object_mut()
                .unwrap()
                .remove("projectIterationPlans");
        } else if base_scope == "tasks" || base_scope.starts_with("task-column:") {
            // A task may show a link to its source; read just the linked identities, not the demand module.
            let mut stmt = self
                .db
                .prepare(
                    "SELECT r.id,
                coalesce(json_extract(r.payload,'$.title'),'未命名'),
                coalesce(json_extract(r.payload,'$.project'),''),
                coalesce(json_extract(r.payload,'$.version'),'')
                FROM records r JOIN
                json_each(?1) t ON t.value=r.id WHERE r.kind='requirement'",
                )
                .map_err(error)?;
            let sources: Vec<_> = data["records"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|r| r["source"].as_str())
                .collect();
            let rows = stmt.query_map([json!(sources).to_string()], |r| Ok(json!({"kind":"requirement","id":r.get::<_,String>(0)?,
                "fields":{"title":r.get::<_,String>(1)?,"project":r.get::<_,String>(2)?,"version":r.get::<_,String>(3)?}}))).map_err(error)?;
            data["relatedSources"] =
                Value::Array(rows.collect::<rusqlite::Result<_>>().map_err(error)?);
        }
        Ok(data)
    }

    pub fn work_links(&self, id: &str, offset: u32) -> Result<Value> {
        let mut query = self.db.prepare_cached("WITH links AS (
            SELECT r.rowid AS seq, r.id, json_extract(r.payload,'$.title') AS title,
              EXISTS (SELECT 1 FROM json_each(current.payload,'$.dependencies') WHERE value=r.id) AS previous,
              EXISTS (SELECT 1 FROM json_each(r.payload,'$.dependencies') WHERE value=current.id) AS following
            FROM records current JOIN records r ON r.kind=current.kind WHERE current.id=?1
        ) SELECT id,coalesce(title,id),previous,following,count(*) OVER() FROM links
          WHERE previous OR following ORDER BY seq LIMIT 20 OFFSET ?2").map_err(error)?;
        let mut total = 0;
        let rows = query
            .query_map(params![id, offset], |row| {
                total = row.get::<_, i64>(4)?;
                Ok(
                    json!({"id":row.get::<_,String>(0)?,"title":row.get::<_,String>(1)?,
                "previous":row.get::<_,bool>(2)?,"following":row.get::<_,bool>(3)?}),
                )
            })
            .map_err(error)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(error)?;
        Ok(json!({"total":total,"records":rows}))
    }

    pub fn workspace_record(&self, id: &str) -> Result<Value> {
        let (kind, fields, source) = contents(&self.db, id)?;
        Ok(json!({"id":id,"kind":kind,"fields":fields,"source":source,"files":files(&self.db,id)?}))
    }

    pub fn search_workspace_records(&self, query: &str) -> Result<Vec<Value>> {
        let query = query.trim();
        if query.is_empty() {
            return Ok(Vec::new());
        }
        let query: String = query.chars().take(100).collect();
        let mut stmt = self.db.prepare("SELECT id,kind,coalesce(json_extract(payload,'$.title'),'未命名'),
            coalesce(json_extract(payload,'$.project'),''),coalesce(json_extract(payload,'$.version'),'')
            FROM records WHERE kind IN ('task','requirement','invoice')
            AND (id IN (SELECT entity FROM business_numbers WHERE instr(lower(code),lower(?1))>0) OR instr(lower(coalesce(json_extract(payload,'$.title'),'')),lower(?1))>0
            OR instr(lower(coalesce(json_extract(payload,'$.number'),'')),lower(?1))>0)
            ORDER BY rowid DESC LIMIT 30").map_err(error)?;
        let rows = stmt.query_map([query], |row| Ok(json!({"id":row.get::<_,String>(0)?,"kind":row.get::<_,String>(1)?,
            "fields":{"title":row.get::<_,String>(2)?,"project":row.get::<_,String>(3)?,"version":row.get::<_,String>(4)?}}))).map_err(error)?;
        rows.collect::<rusqlite::Result<_>>().map_err(error)
    }

    fn workspace_overview(&self, preferences: &Value) -> Result<Value> {
        let (task_total, task_open) = self.db.query_row(
            "SELECT count(*),coalesce(sum(coalesce(json_extract(payload,'$.status'),'') NOT IN ('done','closed')),0) FROM records WHERE kind='task'",
            [], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
        ).map_err(error)?;
        let pending_pool: i64 = self.db.query_row(
            "SELECT count(*) FROM records WHERE kind='requirement' AND coalesce(json_extract(payload,'$.version'),'')=''",
            [], |r| r.get(0),
        ).map_err(error)?;
        let (recognized, failed, conformed_cents) = self.db.query_row(
            "SELECT coalesce(sum(json_extract(payload,'$.ocr')='已识别'),0),
             coalesce(sum(json_extract(payload,'$.ocr')='失败'),0),
             coalesce(sum(CASE WHEN coalesce(json_extract(payload,'$.direction'),'')<>'进项' THEN json_extract(payload,'$.cents') ELSE 0 END),0)
             FROM records WHERE kind='invoice'",
            [], |r| Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?,r.get::<_,i64>(2)?)),
        ).map_err(error)?;
        let project_names_sql = "SELECT id,
            coalesce(json_extract(payload,'$.title'),'未命名'),coalesce(json_extract(payload,'$.end'),''),
            coalesce(json_extract(payload,'$.priority'),''),
            coalesce((SELECT json_extract(s.payload,'$.title') FROM records s WHERE s.kind='status' AND s.id=json_extract(t.payload,'$.status')),'未分类')
            ,json_extract(t.payload,'$.code') FROM records t WHERE kind='task' AND coalesce(json_extract(payload,'$.status'),'') NOT IN ('done','closed')
            ORDER BY rowid LIMIT 5";
        let mut preview = self.db.prepare(project_names_sql).map_err(error)?;
        let recent_tasks: Vec<Value> = preview.query_map([], |row| {
            let priority: String = row.get(3)?;
            let priority = match priority.as_str() { "urgent" => "紧急", "high" => "高", "low" => "低", _ => "中" };
            Ok(json!({"id":row.get::<_,String>(0)?,"title":row.get::<_,String>(1)?,
                "code":row.get::<_,String>(5)?,"endDate":row.get::<_,String>(2)?,"priority":priority,"status":row.get::<_,String>(4)?}))
        }).map_err(error)?.collect::<rusqlite::Result<_>>().map_err(error)?;
        let mut preview = self.db.prepare("SELECT id,coalesce(json_extract(payload,'$.title'),'未命名'),
            coalesce(json_extract(payload,'$.origin'),'未填写'),coalesce(json_extract(payload,'$.priority'),'')
            FROM records WHERE kind='requirement' AND coalesce(json_extract(payload,'$.version'),'')='' ORDER BY rowid LIMIT 3").map_err(error)?;
        let recent_pool: Vec<Value> = preview
            .query_map([], |row| {
                let priority: String = row.get(3)?;
                let priority = match priority.as_str() {
                    "urgent" => "紧急",
                    "high" => "高",
                    "low" => "低",
                    _ => "中",
                };
                Ok(
                    json!({"id":row.get::<_,String>(0)?,"title":row.get::<_,String>(1)?,
                "source":row.get::<_,String>(2)?,"priority":priority}),
                )
            })
            .map_err(error)?
            .collect::<rusqlite::Result<_>>()
            .map_err(error)?;
        let mut iterations = HashMap::<(String, String), &str>::new();
        for plan in preferences["projectIterationPlans"]
            .as_array()
            .into_iter()
            .flatten()
        {
            if let Some(version) = plan["version"]
                .as_str()
                .filter(|value| !value.trim().is_empty())
            {
                iterations.insert(
                    (text(plan, "project").into(), version.into()),
                    match text(plan, "stage") {
                        stage @ ("develop" | "review" | "release") => stage,
                        _ => "plan",
                    },
                );
            }
        }
        let mut groups = self.db.prepare("SELECT DISTINCT coalesce(json_extract(payload,'$.project'),''),json_extract(payload,'$.version')
            FROM records WHERE kind='requirement' AND coalesce(json_extract(payload,'$.version'),'')<>''").map_err(error)?;
        let rows = groups
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(error)?;
        for row in rows {
            iterations.entry(row.map_err(error)?).or_insert("plan");
        }
        let date: String = self
            .db
            .query_row("SELECT date('now','localtime')", [], |r| r.get(0))
            .map_err(error)?;
        let now = NaiveDate::parse_from_str(&date, "%Y-%m-%d").map_err(error)?;
        let first = now.with_day(1).unwrap_or(now);
        let since = first
            .checked_sub_months(chrono::Months::new(2))
            .unwrap_or(first);
        let month_start = since.format("%Y-%m").to_string();
        let month_end = now.format("%Y-%m").to_string();
        let mut totals = self.db.prepare("SELECT kind, ym, count(*) FROM (
            SELECT kind, substr(coalesce(nullif(json_extract(payload,'$.date'),''),
                nullif(json_extract(payload,'$.start'),''), json_extract(payload,'$.end')),1,7) ym
            FROM records WHERE kind IN ('task','requirement','invoice')) WHERE ym BETWEEN ?1 AND ?2 GROUP BY kind,ym").map_err(error)?;
        let totals_rows = totals
            .query_map([month_start, month_end], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            })
            .map_err(error)?;
        let mut monthly: HashMap<String, HashMap<String, i64>> = HashMap::new();
        for row in totals_rows {
            let (kind, month, count) = row.map_err(error)?;
            monthly.entry(kind).or_default().insert(month, count);
        }
        let mut names = self.db.prepare("SELECT DISTINCT coalesce(json_extract(payload,'$.owner'),''),
            coalesce(json_extract(payload,'$.proposer'),''),coalesce(json_extract(payload,'$.participants'),'')
            FROM records WHERE kind IN ('task','requirement')").map_err(error)?;
        let name_rows = names
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(error)?;
        let mut people = HashSet::new();
        for row in name_rows {
            let (owner, proposer, participants) = row.map_err(error)?;
            for name in [owner.as_str(), proposer.as_str()]
                .into_iter()
                .chain(participants.split([',', '，', '、']))
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                people.insert(name.to_owned());
            }
        }
        let mut stages = HashMap::new();
        for &stage in iterations.values() {
            *stages.entry(stage).or_insert(0_usize) += 1;
        }
        Ok(json!({
            "iterationStages": stages,
            "taskTotal": task_total, "taskOpen": task_open, "pendingPool": pending_pool,
            "monthly":monthly, "people":people.len(),
            "recentTasks": recent_tasks, "recentPool": recent_pool,
            "recognizedInvoices": recognized, "failedInvoices": failed, "outInvoiceCents": conformed_cents,
            "iterations": iterations.len(), "releasedIterations": stages.get("release").copied().unwrap_or(0)
        }))
    }

    fn snapshot_query(&self, query: SnapshotQuery<'_>) -> Result<Value> {
        let SnapshotQuery {
            scope,
            kinds,
            date_range,
            slim_descriptions,
            offset,
        } = query;
        let mut args = Vec::new();
        let mut predicate = String::from("1");
        if let Some([kind]) = kinds {
            predicate = "kind=?1".into();
            args.push((*kind).to_owned());
        } else if let Some(kinds) = kinds {
            predicate = "kind IN (SELECT value FROM json_each(?1))".into();
            args.push(json!(kinds).to_string());
        }
        // The normalized route selects exactly one filter, including search variants.
        match scope {
            "requirements" => predicate.push_str(" AND (kind<>'task' OR source IS NOT NULL)"),
            "req-pool" => predicate.push_str(
                " AND (kind<>'requirement' OR coalesce(json_extract(payload,'$.version'),'')='')",
            ),
            "task-calendar" | "req-pool-assigned" => predicate.push_str(
                " AND (kind<>'requirement' OR coalesce(json_extract(payload,'$.version'),'')<>'')",
            ),
            _ => {}
        }
        if let Some((start, end)) = date_range {
            args.extend([start.to_owned(), end.to_owned()]);
            predicate.push_str(" AND (kind NOT IN ('task','requirement')
                OR (coalesce(json_extract(payload,'$.start'),'')='' AND coalesce(json_extract(payload,'$.end'),'')='')
                OR (coalesce(nullif(json_extract(payload,'$.start'),''), json_extract(payload,'$.end'))<=?3
                AND coalesce(nullif(json_extract(payload,'$.end'),''), json_extract(payload,'$.start'))>=?2))");
        }
        if let Some(status) = scope.strip_prefix("task-column:") {
            args.push(status.to_owned());
            predicate.push_str(" AND coalesce(json_extract(payload,'$.status'),'')=?2");
        }
        let direction = if scope == "invoices" { "DESC" } else { "ASC" };
        let limit = if kinds.is_some() {
            "LIMIT 20 OFFSET ?"
        } else {
            ""
        };
        let total: i64 = if offset == 0 && !scope.starts_with("task-column:") {
            self.db
                .query_row(
                    &format!("SELECT count(*) FROM records WHERE {predicate}"),
                    rusqlite::params_from_iter(args.iter()),
                    |r| r.get(0),
                )
                .map_err(error)?
        } else {
            0
        };
        let mut status_counts = None;
        if offset == 0 && (scope == "tasks" || scope.starts_with("req-pool")) {
            let sql = format!("SELECT CASE WHEN kind='requirement' AND coalesce(json_extract(payload,'$.version'),'')='' THEN '__pool'
                ELSE coalesce(json_extract(payload,'$.status'),'') END AS label_id,count(*) FROM records WHERE {predicate} GROUP BY label_id");
            let mut stmt = self.db.prepare_cached(&sql).map_err(error)?;
            let counts = stmt
                .query_map(rusqlite::params_from_iter(args.iter()), |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
                })
                .map_err(error)?
                .collect::<rusqlite::Result<HashMap<_, _>>>()
                .map_err(error)?;
            status_counts = Some(counts);
        }
        if kinds.is_some() {
            args.push(offset.to_string());
        }
        let sql = format!("SELECT id,kind,payload,source FROM records WHERE {predicate} ORDER BY rowid {direction} {limit}");
        let mut query = self.db.prepare_cached(&sql).map_err(error)?;
        let rows = query
            .query_map(rusqlite::params_from_iter(args.iter()), |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?,
                ))
            })
            .map_err(error)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(error)?;
        let ids: Vec<_> = rows.iter().map(|r| &r.0).collect();
        let mut metadata = HashMap::<String, Vec<FileInfo>>::new();
        let mut statement = self
            .db
            .prepare_cached(
                "SELECT owner,id,name,original,length(data) FROM files
            WHERE owner IN (SELECT value FROM json_each(?1)) ORDER BY owner,original DESC,rowid",
            )
            .map_err(error)?;
        let attached = statement
            .query_map([json!(ids).to_string()], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    FileInfo {
                        id: r.get(1)?,
                        name: r.get(2)?,
                        original: r.get(3)?,
                        size: r.get(4)?,
                    },
                ))
            })
            .map_err(error)?;
        for row in attached {
            let (owner, info) = row.map_err(error)?;
            metadata.entry(owner).or_default().push(info);
        }
        let mut records = Vec::new();
        for (id, kind, payload, source) in rows {
            let attached = metadata.remove(&id).unwrap_or_default();
            let mut fields = parse(payload)?;
            if slim_descriptions {
                if let Some(map) = fields.as_object_mut() {
                    if let Some(text) = map.get("description").and_then(Value::as_str) {
                        if text.chars().count() > 160 {
                            let preview: String = text.chars().take(160).collect();
                            map.insert("description".to_owned(), Value::String(preview));
                            map.insert("_slimDescription".to_owned(), Value::Bool(true));
                        }
                    }
                }
            }
            records.push(Value::Object(serde_json::Map::from_iter([
                ("id".to_owned(), Value::String(id)),
                ("kind".to_owned(), Value::String(kind)),
                ("fields".to_owned(), fields),
                (
                    "source".to_owned(),
                    source.map_or(Value::Null, Value::String),
                ),
                (
                    "files".to_owned(),
                    serde_json::to_value(attached).map_err(error)?,
                ),
            ])));
        }
        if offset > 0 || scope.starts_with("task-column:") {
            return Ok(json!({"records":records}));
        }
        let mut query = self
            .db
            .prepare("SELECT key,value FROM preferences WHERE key<>'projectIterationPlans' OR ?1")
            .map_err(error)?;
        let rows = query
            .query_map([matches!(scope, "home" | "test")], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(error)?;
        let mut preferences = serde_json::Map::new();
        for row in rows {
            let (key, value) = row.map_err(error)?;
            preferences.insert(key, parse(value)?);
        }
        if matches!(scope, "tools" | "test") {
            let extra: String = self
                .db
                .query_row(
                    "SELECT json_group_object(entity,code) FROM business_numbers WHERE prefix='GJ'",
                    [],
                    |r| r.get(0),
                )
                .map_err(error)?;
            preferences.insert("businessNumbers".into(), parse(extra)?);
        }
        let mut result = json!({"total":total, "records":records, "preferences":preferences});
        if matches!(
            scope,
            "requirements" | "documents" | "req-pool" | "req-pool-assigned" | "req-pool-all"
        ) {
            let count: i64 = self.db.query_row("SELECT coalesce((SELECT json_array_length(value) FROM preferences WHERE key='projectIterationPlans'),0)",[],|r| r.get(0)).map_err(error)?;
            result["hasPlans"] = json!(count > 0);
        }
        if let Some(counts) = status_counts {
            result["statusCounts"] = json!(counts);
        }
        if scope == "requirements" {
            result["loadIterationCodes"] = json!(true);
        }
        Ok(result)
    }

    pub fn save(&mut self, save: Save) -> Result<String> {
        let tx = self.db.transaction().map_err(error)?;
        let id = Self::save_in(&tx, save)?;
        tx.commit().map_err(error)?;
        Ok(id)
    }

    pub(crate) fn save_in(tx: &Transaction<'_>, mut save: Save) -> Result<String> {
        if save.added_files.len() > FILES_LIMIT {
            return Err("一次最多添加 50 个附件".into());
        }
        let fields_map = save.fields.as_object_mut().ok_or("记录字段无效")?;
        let successors = fields_map.remove("successors");
        let keep_description = fields_map
            .remove("_slimDescription")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let new = save.id.is_none();
        let id = save.id.take().unwrap_or_else(|| Uuid::new_v4().to_string());
        let mut previous = Value::Null;
        if !new {
            let (old_kind, fields, _) = contents(tx, &id)?;
            previous = fields;
            if old_kind != save.kind {
                return Err("记录类型不匹配".into());
            }
            if keep_description {
                if let Some(prev_desc) = previous.get("description") {
                    save.fields["description"] = prev_desc.clone();
                }
            }
            save.fields["code"] = previous["code"].clone();
        } else if save.kind == "invoice" {
            return Err("请先导入发票原件".into());
        }
        if matches!(save.kind.as_str(), "task" | "requirement") {
            for key in ["project", "category", "status"] {
                if key == "status" && save.kind == "requirement" {
                    continue;
                }
                let value = text(&save.fields, key);
                if !value.is_empty() && value != text(&previous, key) && disabled(tx, key, value)? {
                    return Err("所选基础资料已停用，请重新选择".into());
                }
            }
        }
        validate(tx, &id, &save.kind, &save.fields)?;
        if new {
            insert_record(tx, &id, &save.kind, &save.fields, None)?;
        } else {
            tx.execute(
                "UPDATE records SET payload=?2 WHERE id=?1",
                params![id, save.fields.to_string()],
            )
            .map_err(error)?;
        }
        if matches!(save.kind.as_str(), "task" | "requirement") {
            if let Some(successors) = successors {
                update_successors(tx, &id, &save.kind, successors)?;
                validate_dependencies(tx, &id, &save.kind, &save.fields)?;
            }
        }
        for file in save.removed_files {
            tx.execute(
                "DELETE FROM files WHERE owner=?1 AND id=?2 AND original=0",
                params![id, file],
            )
            .map_err(error)?;
        }
        for path in save.added_files {
            insert_file(tx, &id, read_file(&path, false)?, false)?;
        }
        Ok(id)
    }

    pub fn move_schedule(&mut self, id: &str, days: i32) -> Result<usize> {
        let tx = self.db.transaction().map_err(error)?;
        let (kind, moved, _) = contents(&tx, id)?;
        if !matches!(kind.as_str(), "task" | "requirement") || date_range(&moved).is_none() {
            return Err("请选择已排期的任务或需求".into());
        }
        if days == 0 {
            return Ok(0);
        }

        let mut records = work_fields(&tx, &kind)?;
        let mut successors: HashMap<String, Vec<String>> = HashMap::new();
        for (record, fields) in &records {
            for previous in dependencies(fields) {
                successors
                    .entry(previous.to_owned())
                    .or_default()
                    .push(record.clone());
            }
        }
        let mut affected = HashSet::new();
        let mut upcoming = vec![id.to_owned()];
        while let Some(record) = upcoming.pop() {
            if affected.insert(record.clone()) {
                upcoming.extend(successors.get(&record).into_iter().flatten().cloned());
            }
        }

        // Process a successor after all its affected predecessors have settled.
        let mut pending: HashMap<_, _> = affected
            .iter()
            .map(|record| {
                let count = dependencies(&records[record])
                    .filter(|previous| affected.contains(*previous))
                    .count();
                (record.clone(), count)
            })
            .collect();
        let mut ready: VecDeque<_> = pending
            .iter()
            .filter(|(_, count)| **count == 0)
            .map(|(record, _)| record.clone())
            .collect();
        let mut changed = 0;
        while let Some(record) = ready.pop_front() {
            pending.remove(&record);
            let fields = &records[&record];
            if let Some((start, _)) = date_range(fields) {
                let earliest = dependencies(fields)
                    .filter_map(|previous| {
                        records
                            .get(previous)
                            .and_then(date_range)
                            .map(|(_, end)| end)
                    })
                    .max();
                let target = start
                    .checked_add_signed(TimeDelta::days(if record == id {
                        i64::from(days)
                    } else {
                        0
                    }))
                    .ok_or("移动后的日期超出有效范围")?;
                let next = earliest.map_or(target, |end| target.max(end + TimeDelta::days(1)));
                if next != start {
                    let fields = records.get_mut(&record).ok_or("该记录已不存在")?;
                    shift_dates(fields, next - start)?;
                    tx.execute(
                        "UPDATE records SET payload=?2 WHERE id=?1",
                        params![record, fields.to_string()],
                    )
                    .map_err(error)?;
                    changed += 1;
                }
            }
            for successor in successors.get(&record).into_iter().flatten() {
                if let Some(count) = pending.get_mut(successor) {
                    *count -= 1;
                    if *count == 0 {
                        ready.push_back(successor.clone());
                    }
                }
            }
        }
        if !pending.is_empty() {
            return Err("排期存在环形依赖".into());
        }
        tx.commit().map_err(error)?;
        Ok(changed)
    }

    pub fn import_invoices(&mut self, paths: Vec<PathBuf>) -> Result<Vec<String>> {
        if paths.len() > FILES_LIMIT {
            return Err("一次最多导入 50 张发票".into());
        }
        let tx = self.db.transaction().map_err(error)?;
        let mut ids = Vec::new();
        for path in paths {
            let file = read_file(&path, true)?;
            let id = Uuid::new_v4().to_string();
            let title = path
                .file_stem()
                .and_then(|name| name.to_str())
                .unwrap_or(&file.name);
            insert_record(
                &tx,
                &id,
                "invoice",
                &json!({"title":title,"ocr":"待识别","direction":"销项"}),
                None,
            )?;
            insert_file(&tx, &id, file, true)?;
            ids.push(id);
        }
        tx.commit().map_err(error)?;
        Ok(ids)
    }

    pub fn recognize(&mut self, id: &str, before: Value, result: Value) -> Result<()> {
        let (kind, mut current, _) = contents(&self.db, id)?;
        if kind != "invoice" {
            return Err("请选择发票".into());
        }
        // The text layer independently showed a blank buyer tax cell. Do not clear
        // a code the user changed after recognition began, or any other value.
        if result["clearBuyerTax"] == true
            && result["buyerTax"].as_str() == Some("")
            && current["buyer"] == before["buyer"]
            && current["buyerTax"] == before["buyerTax"]
            && current["sellerTax"] == before["sellerTax"]
            && current["buyerTax"] == current["sellerTax"]
        {
            current["buyerTax"] = json!("");
        }
        for field in [
            "title",
            "type",
            "number",
            "date",
            "seller",
            "sellerTax",
            "buyer",
            "buyerTax",
            "cents",
            "taxCents",
            "netCents",
        ] {
            if !result[field].is_null()
                && result[field].as_str() != Some("")
                && current[field] == before[field]
            {
                current[field] = result[field].clone();
                if field == "buyer" {
                    current["buyerNameVerified"] = result["buyerNameVerified"].clone();
                }
            }
        }
        current["ocr"] = result["ocr"].clone();
        current["recognition"] = result["recognition"].clone();
        validate(&self.db, id, &kind, &current)?;
        self.db
            .execute(
                "UPDATE records SET payload=?2 WHERE id=?1",
                params![id, current.to_string()],
            )
            .map_err(error)?;
        Ok(())
    }

    pub fn convert(&mut self, source: &str) -> Result<String> {
        let tx = self.db.transaction().map_err(error)?;
        let id = Self::convert_in(&tx, source)?;
        tx.commit().map_err(error)?;
        Ok(id)
    }

    pub(crate) fn convert_in(tx: &Transaction<'_>, source: &str) -> Result<String> {
        let (kind, previous, _) = contents(tx, source)?;
        if kind != "requirement" || text(&previous, "version").is_empty() {
            return Err("请先为需求分配迭代".into());
        }
        let existing = tx
            .query_row(
                "SELECT id FROM records WHERE source=?1 AND kind='task' LIMIT 1",
                [source],
                |row| row.get(0),
            )
            .optional()
            .map_err(error)?;
        if let Some(id) = existing {
            return Ok(id);
        }
        let mut data = json!({"status": if disabled(tx,"status","todo")? { "" } else { "todo" }});
        for key in ["category", "project"] {
            if disabled(tx, key, text(&previous, key))? {
                return Err("需求引用了已停用的项目或分类，请先启用或更改后再转为任务".into());
            }
        }
        for key in [
            "title",
            "description",
            "category",
            "priority",
            "project",
            "start",
            "end",
        ] {
            data[key] = previous[key].clone();
        }
        let id = Uuid::new_v4().to_string();
        insert_record(tx, &id, "task", &data, Some(source))?;
        copy_files(tx, source, &id)?;
        Ok(id)
    }

    pub fn remove(&mut self, ids: Vec<String>) -> Result<()> {
        let tx = self.db.transaction().map_err(error)?;
        for id in ids {
            let (kind, _, _) = contents(&tx, &id)?;
            let references = match kind.as_str() {
                "status" => Some(("status", "todo")),
                "category" => Some(("category", "")),
                _ => None,
            };
            if kind == "project" {
                let used: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM records WHERE kind='requirement' AND json_extract(payload,'$.project')=?1)",
                    [&id], |row| row.get(0),
                ).map_err(error)?;
                if used {
                    return Err("该项目仍有关联需求，请先调整需求的所属项目".into());
                }
                tx.execute("UPDATE records SET payload=json_set(payload,'$.project','') WHERE kind='task' AND json_extract(payload,'$.project')=?1",[&id]).map_err(error)?;
            }
            if let Some((field, fallback)) = references {
                let fallback = if id == fallback { "" } else { fallback };
                tx.execute("UPDATE records SET payload=json_set(payload,?2,?3) WHERE kind IN ('task','requirement') AND json_extract(payload,?2)=?1",
                    params![id,format!("$.{field}"),fallback]).map_err(error)?;
            }
            if matches!(kind.as_str(), "task" | "requirement") {
                tx.execute(
                    "UPDATE records SET payload=json_set(payload,'$.dependencies',
                    (SELECT json_group_array(value) FROM json_each(payload,'$.dependencies')
                     WHERE value <> ?1 AND value NOT IN (SELECT id FROM records WHERE source=?1)))
                    WHERE kind IN ('task','requirement') AND EXISTS(
                      SELECT 1 FROM json_each(payload,'$.dependencies')
                      WHERE value=?1 OR value IN (SELECT id FROM records WHERE source=?1))",
                    [&id],
                )
                .map_err(error)?;
            }
            tx.execute("DELETE FROM records WHERE id=?1", [&id])
                .map_err(error)?;
        }
        tx.commit().map_err(error)?;
        Ok(())
    }
}

fn copy_files(tx: &Transaction<'_>, source: &str, owner: &str) -> Result<()> {
    for file in files(tx, source)? {
        tx.execute(
            "INSERT INTO files SELECT ?1,?2,name,original,data FROM files WHERE id=?3",
            params![Uuid::new_v4().to_string(), owner, file.id],
        )
        .map_err(error)?;
    }
    Ok(())
}

fn work_fields(db: &Connection, kind: &str) -> Result<HashMap<String, Value>> {
    let mut query = db
        .prepare("SELECT id,payload FROM records WHERE kind=?1")
        .map_err(error)?;
    let rows = query
        .query_map([kind], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(error)?;
    rows.map(|row| {
        let (id, payload) = row.map_err(error)?;
        Ok((id, parse(payload)?))
    })
    .collect()
}

fn date_range(fields: &Value) -> Option<(NaiveDate, NaiveDate)> {
    let start = schedule_date(fields, "start");
    let end = schedule_date(fields, "end");
    Some((start.or(end)?, end.or(start)?))
}

fn schedule_date(fields: &Value, key: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(text(fields, key), "%Y-%m-%d")
        .ok()
        .filter(|date| (1..=9999).contains(&date.year()))
}

fn shift_dates(fields: &mut Value, offset: TimeDelta) -> Result<()> {
    for key in ["start", "end"] {
        if text(fields, key).is_empty() {
            continue;
        }
        let date = schedule_date(fields, key)
            .and_then(|date| date.checked_add_signed(offset))
            .filter(|date| (1..=9999).contains(&date.year()))
            .ok_or("移动后的日期超出有效范围")?;
        fields[key] = json!(date.to_string());
    }
    Ok(())
}

fn update_successors(tx: &Transaction<'_>, id: &str, kind: &str, successors: Value) -> Result<()> {
    let selected: HashSet<String> = serde_json::from_value::<Vec<String>>(successors)
        .map_err(error)?
        .into_iter()
        .collect();
    let mut recognized = 0;
    for (candidate, mut fields) in work_fields(tx, kind)? {
        let wanted = selected.contains(&candidate);
        if wanted {
            if candidate == id {
                return Err("后置记录会形成环形依赖".into());
            }
            recognized += 1;
        }
        let mut dependencies = fields["dependencies"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        let follows = dependencies.iter().any(|value| value == id);
        if follows == wanted {
            continue;
        }
        if wanted {
            dependencies.push(json!(id));
        } else {
            dependencies.retain(|value| value != id);
        }
        fields["dependencies"] = json!(dependencies);
        tx.execute(
            "UPDATE records SET payload=?2 WHERE id=?1",
            params![candidate, fields.to_string()],
        )
        .map_err(error)?;
    }
    if recognized != selected.len() {
        return Err("部分后置记录已不存在".into());
    }
    Ok(())
}

pub fn restore_snapshot(store: &mut Store, source: &Path) -> Result<()> {
    if source.canonicalize().map_err(error)? == store.path.canonicalize().map_err(error)? {
        return Err("请选择外部备份文件".into());
    }
    let incoming =
        Connection::open_with_flags(source, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(error)?;
    let application_id: i64 = incoming
        .pragma_query_value(None, "application_id", |row| row.get(0))
        .map_err(error)?;
    let version: i64 = incoming
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(error)?;
    let check: String = incoming
        .pragma_query_value(None, "integrity_check", |row| row.get(0))
        .map_err(error)?;
    if application_id != 1095519553 || version != 1 || check != "ok" {
        return Err("备份不是当前版本的 EngDesign 数据库，或文件已损坏".into());
    }
    for table in ["records", "files", "preferences"] {
        let kind: String = incoming
            .query_row(
                "SELECT type FROM sqlite_schema WHERE name=?1",
                [table],
                |row| row.get(0),
            )
            .map_err(error)?;
        if kind != "table" {
            return Err("备份数据表结构无效".into());
        }
    }
    let rollback = store.path.with_file_name("before-restore.sqlite");
    store.db.backup(MAIN_DB, rollback, None).map_err(error)?;
    let backup = rusqlite::backup::Backup::new(&incoming, &mut store.db).map_err(error)?;
    backup
        .run_to_completion(64, std::time::Duration::from_millis(10), None)
        .map_err(error)?;
    drop(backup);
    crate::documents::ensure_tables(&store.db)?;
    crate::library::schema(&store.db)
}
