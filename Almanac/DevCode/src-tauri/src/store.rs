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
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("文件名无效")?
        .into();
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
        let suffix = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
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
                for (index, (id, title)) in records.into_iter().enumerate() {
                    let code = format!(
                        "{}-{:04}",
                        if kind == "status" { "ST" } else { "CT" },
                        index + 1
                    );
                    insert_record(
                        &tx,
                        id,
                        kind,
                        &json!({"title":title,"code":code,"note":"","enabled":true}),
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
        self.snapshot_query(None, false, false, false, false, None)
    }

    pub fn snapshot_scope(&self, scope: &str) -> Result<Value> {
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
        let kinds: &[&str] = match base_scope {
            "home" | "settings" | "tools" => &[],
            "tasks" => &["task", "project", "status", "category"],
            "task-calendar" | "requirements" => {
                &["task", "requirement", "project", "status", "category"]
            }
            "req-pool" => &["requirement", "project", "status", "category"],
            "invoices" => &["invoice"],
            "documents" => &["project"],
            "basic" => &["project", "status", "category"],
            _ => return Err("不支持的数据范围".into()),
        };
        let mut data = self.snapshot_query(
            Some(kinds),
            base_scope == "requirements",
            base_scope == "req-pool",
            base_scope == "task-calendar",
            true,
            date_range,
        )?;
        if base_scope == "home" {
            data["overview"] = self.workspace_overview(&data["preferences"])?;
        } else if base_scope == "tasks" {
            // A task may show a link to its source; read just the linked identities, not the demand module.
            let mut stmt = self
                .db
                .prepare(
                    "SELECT r.id,
                coalesce(json_extract(r.payload,'$.title'),'未命名'),
                coalesce(json_extract(r.payload,'$.project'),''),
                coalesce(json_extract(r.payload,'$.version'),'')
                FROM records r JOIN
                (SELECT DISTINCT source FROM records WHERE kind='task' AND source IS NOT NULL) t
                ON t.source=r.id WHERE r.kind='requirement'",
                )
                .map_err(error)?;
            let rows = stmt.query_map([], |r| Ok(json!({"kind":"requirement","id":r.get::<_,String>(0)?,
                "fields":{"title":r.get::<_,String>(1)?,"project":r.get::<_,String>(2)?,"version":r.get::<_,String>(3)?}}))).map_err(error)?;
            data["relatedSources"] =
                Value::Array(rows.collect::<rusqlite::Result<_>>().map_err(error)?);
        }
        Ok(data)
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
            AND (instr(lower(coalesce(json_extract(payload,'$.title'),'')),lower(?1))>0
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
            FROM records t WHERE kind='task' AND coalesce(json_extract(payload,'$.status'),'') NOT IN ('done','closed')
            ORDER BY rowid LIMIT 5";
        let mut preview = self.db.prepare(project_names_sql).map_err(error)?;
        let recent_tasks: Vec<Value> = preview.query_map([], |row| {
            let priority: String = row.get(3)?;
            let priority = match priority.as_str() { "urgent" => "紧急", "high" => "高", "low" => "低", _ => "中" };
            Ok(json!({"id":row.get::<_,String>(0)?,"title":row.get::<_,String>(1)?,
                "endDate":row.get::<_,String>(2)?,"priority":priority,"status":row.get::<_,String>(4)?}))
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
        let mut iterations = HashMap::<(String, String), bool>::new();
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
                    text(plan, "stage") == "release",
                );
            }
        }
        let mut groups = self.db.prepare("SELECT DISTINCT coalesce(json_extract(payload,'$.project'),''),json_extract(payload,'$.version')
            FROM records WHERE kind='requirement' AND coalesce(json_extract(payload,'$.version'),'')<>''").map_err(error)?;
        let rows = groups
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(error)?;
        for row in rows {
            iterations.entry(row.map_err(error)?).or_insert(false);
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
        Ok(json!({
            "taskTotal": task_total, "taskOpen": task_open, "pendingPool": pending_pool,
            "monthly":monthly, "people":people.len(),
            "recentTasks": recent_tasks, "recentPool": recent_pool,
            "recognizedInvoices": recognized, "failedInvoices": failed, "outInvoiceCents": conformed_cents,
            "iterations": iterations.len(), "releasedIterations": iterations.values().filter(|v| **v).count()
        }))
    }

    fn snapshot_query(
        &self,
        kinds: Option<&[&str]>,
        linked_tasks_only: bool,
        unassigned_requirements_only: bool,
        assigned_requirements_only: bool,
        slim_descriptions: bool,
        date_range: Option<(&str, &str)>,
    ) -> Result<Value> {
        let mut sql_args: Vec<String> = Vec::new();
        let (sql, files_sql) = match kinds {
            None => (
                "SELECT id,kind,payload,source FROM records ORDER BY rowid",
                "SELECT f.owner,f.id,f.name,f.original,length(f.data) FROM files f ORDER BY f.owner,f.original DESC,f.rowid",
            ),
            Some([]) => ("SELECT id,kind,payload,source FROM records WHERE 0", ""),
            Some(kinds) if assigned_requirements_only && date_range.is_some() => {
                let (start, end) = date_range.unwrap();
                sql_args.push(serde_json::to_string(kinds).map_err(error)?);
                sql_args.push(start.to_owned());
                sql_args.push(end.to_owned());
                (
                    "SELECT id,kind,payload,source FROM records WHERE kind IN (SELECT value FROM json_each(?1))
                     AND (kind<>'requirement' OR coalesce(json_extract(payload,'$.version'),'')<>'')
                     AND (kind NOT IN ('task','requirement')
                          OR (coalesce(json_extract(payload,'$.start'),'')='' AND coalesce(json_extract(payload,'$.end'),'')='')
                          OR (coalesce(nullif(json_extract(payload,'$.start'),''), json_extract(payload,'$.end'))<=?3
                              AND coalesce(nullif(json_extract(payload,'$.end'),''), json_extract(payload,'$.start'))>=?2))
                     ORDER BY rowid",
                    "SELECT f.owner,f.id,f.name,f.original,length(f.data) FROM files f JOIN records r ON r.id=f.owner
                     WHERE r.kind IN (SELECT value FROM json_each(?1))
                     AND (r.kind<>'requirement' OR coalesce(json_extract(r.payload,'$.version'),'')<>'')
                     AND (r.kind NOT IN ('task','requirement')
                          OR (coalesce(json_extract(r.payload,'$.start'),'')='' AND coalesce(json_extract(r.payload,'$.end'),'')='')
                          OR (coalesce(nullif(json_extract(r.payload,'$.start'),''), json_extract(r.payload,'$.end'))<=?3
                              AND coalesce(nullif(json_extract(r.payload,'$.end'),''), json_extract(r.payload,'$.start'))>=?2))
                     ORDER BY f.owner,f.original DESC,f.rowid",
                )
            }
            Some(kinds) if unassigned_requirements_only => {
                sql_args.push(serde_json::to_string(kinds).map_err(error)?);
                (
                    "SELECT id,kind,payload,source FROM records WHERE kind IN (SELECT value FROM json_each(?1))
                     AND (kind<>'requirement' OR coalesce(json_extract(payload,'$.version'),'')='') ORDER BY rowid",
                    "SELECT f.owner,f.id,f.name,f.original,length(f.data) FROM files f JOIN records r ON r.id=f.owner WHERE r.kind IN (SELECT value FROM json_each(?1)) AND (r.kind<>'requirement' OR coalesce(json_extract(r.payload,'$.version'),'')='') ORDER BY f.owner,f.original DESC,f.rowid",
                )
            }
            Some(kinds) if assigned_requirements_only => {
                sql_args.push(serde_json::to_string(kinds).map_err(error)?);
                (
                    "SELECT id,kind,payload,source FROM records WHERE kind IN (SELECT value FROM json_each(?1))
                     AND (kind<>'requirement' OR coalesce(json_extract(payload,'$.version'),'')<>'') ORDER BY rowid",
                    "SELECT f.owner,f.id,f.name,f.original,length(f.data) FROM files f JOIN records r ON r.id=f.owner WHERE r.kind IN (SELECT value FROM json_each(?1)) AND (r.kind<>'requirement' OR coalesce(json_extract(r.payload,'$.version'),'')<>'') ORDER BY f.owner,f.original DESC,f.rowid",
                )
            }
            Some(kinds) if linked_tasks_only => {
                sql_args.push(serde_json::to_string(kinds).map_err(error)?);
                (
                    "SELECT id,kind,payload,source FROM records WHERE kind IN (SELECT value FROM json_each(?1))
                     AND (kind<>'task' OR source IS NOT NULL) ORDER BY rowid",
                    "SELECT f.owner,f.id,f.name,f.original,length(f.data) FROM files f JOIN records r ON r.id=f.owner WHERE r.kind IN (SELECT value FROM json_each(?1)) AND (r.kind<>'task' OR r.source IS NOT NULL) ORDER BY f.owner,f.original DESC,f.rowid",
                )
            }
            Some(kinds) => {
                sql_args.push(serde_json::to_string(kinds).map_err(error)?);
                (
                    "SELECT id,kind,payload,source FROM records WHERE kind IN (SELECT value FROM json_each(?1)) ORDER BY rowid",
                    "SELECT f.owner,f.id,f.name,f.original,length(f.data) FROM files f JOIN records r ON r.id=f.owner WHERE r.kind IN (SELECT value FROM json_each(?1)) ORDER BY f.owner,f.original DESC,f.rowid",
                )
            }
        };
        // Batch scoped attachment metadata only; do not materialize BLOBs.
        let mut metadata = HashMap::<String, Vec<FileInfo>>::new();
        if !files_sql.is_empty() {
            let mut statement = self.db.prepare_cached(files_sql).map_err(error)?;
            let files = statement
                .query_map(rusqlite::params_from_iter(sql_args.iter()), |r| {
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
            for row in files {
                let (owner, info) = row.map_err(error)?;
                metadata.entry(owner).or_default().push(info);
            }
        }
        let mut query = self.db.prepare_cached(sql).map_err(error)?;
        let rows = query
            .query_map(rusqlite::params_from_iter(sql_args.iter()), |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?,
                ))
            })
            .map_err(error)?;
        let mut records = Vec::new();
        for row in rows {
            let (id, kind, payload, source) = row.map_err(error)?;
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
        let mut query = self
            .db
            .prepare("SELECT key,value FROM preferences")
            .map_err(error)?;
        let rows = query
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(error)?;
        let mut preferences = serde_json::Map::new();
        for row in rows {
            let (key, value) = row.map_err(error)?;
            preferences.insert(key, parse(value)?);
        }
        Ok(Value::Object(serde_json::Map::from_iter([
            ("records".to_owned(), Value::Array(records)),
            ("preferences".to_owned(), Value::Object(preferences)),
        ])))
    }

    pub fn save(&mut self, mut save: Save) -> Result<String> {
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
        let tx = self.db.transaction().map_err(error)?;
        let mut previous = Value::Null;
        if !new {
            let (old_kind, fields, _) = contents(&tx, &id)?;
            previous = fields;
            if old_kind != save.kind {
                return Err("记录类型不匹配".into());
            }
            if keep_description {
                if let Some(prev_desc) = previous.get("description") {
                    save.fields["description"] = prev_desc.clone();
                }
            }
            if matches!(save.kind.as_str(), "project" | "status" | "category") {
                save.fields["code"] = previous["code"].clone();
            }
        } else if matches!(save.kind.as_str(), "project" | "status" | "category") {
            let prefix = match save.kind.as_str() {
                "project" => "PJ",
                "status" => "ST",
                _ => "CT",
            };
            save.fields["code"] = json!(format!("{prefix}-{}", id[..8].to_uppercase()));
        } else if save.kind == "invoice" {
            return Err("请先导入发票原件".into());
        }
        if matches!(save.kind.as_str(), "task" | "requirement") {
            for key in ["project", "category", "status"] {
                if key == "status" && save.kind == "requirement" {
                    continue;
                }
                let value = text(&save.fields, key);
                if !value.is_empty() && value != text(&previous, key) && disabled(&tx, key, value)?
                {
                    return Err("所选基础资料已停用，请重新选择".into());
                }
            }
        }
        validate(&tx, &id, &save.kind, &save.fields)?;
        if new {
            insert_record(&tx, &id, &save.kind, &save.fields, None)?;
        } else {
            tx.execute(
                "UPDATE records SET payload=?2 WHERE id=?1",
                params![id, save.fields.to_string()],
            )
            .map_err(error)?;
        }
        if matches!(save.kind.as_str(), "task" | "requirement") {
            if let Some(successors) = successors {
                update_successors(&tx, &id, &save.kind, successors)?;
                validate_dependencies(&tx, &id, &save.kind, &save.fields)?;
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
            insert_file(&tx, &id, read_file(&path, false)?, false)?;
        }
        tx.commit().map_err(error)?;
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
        let (kind, previous, _) = contents(&tx, source)?;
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
        let mut data = json!({"status": if disabled(&tx,"status","todo")? { "" } else { "todo" }});
        for key in ["category", "project"] {
            if disabled(&tx, key, text(&previous, key))? {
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
        insert_record(&tx, &id, "task", &data, Some(source))?;
        copy_files(&tx, source, &id)?;
        tx.commit().map_err(error)?;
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
