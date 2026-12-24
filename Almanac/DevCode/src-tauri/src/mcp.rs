mod files;
mod workflow;
use crate::{documents, error, library, Result, Store};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json::{json, Value};
use std::{cell::RefCell, io::BufRead, path::PathBuf};

fn protocol_version(requested: &Value) -> &str {
    requested
        .as_str()
        .filter(|v| {
            matches!(
                *v,
                "2024-11-05" | "2025-03-26" | "2025-06-18" | "2025-11-25"
            )
        })
        .unwrap_or("2025-06-18")
}

#[derive(Clone)]
struct Scope {
    path: PathBuf,
    project: String,
    prefix: String,
    write: bool,
}

fn field<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    v[k].as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| format!("缺少参数 {k}"))
}

impl Scope {
    fn tools(&self) -> Value {
        let mut tools = vec![];
        let mut add = |name: &str, description: &str, keys: &[&str]| {
            let props: Value = keys
                .iter()
                .map(|k| (k.to_string(), json!({"type":"string","minLength":1})))
                .collect();
            tools.push(json!({"name":name,"description":description,"inputSchema":{"type":"object","properties":props,"required":keys,"additionalProperties":false}}));
        };
        add(
            "list_documents",
            "查看当前授权项目及文档编号。多个候选请先让用户选择。",
            &[],
        );
        add(
            "read_document",
            "按业务编号或稳定 ID 读取正文和修订号。",
            &["id"],
        );
        if self.write {
            add(
                "create_document",
                "仅按明确保存指令新建。requestId 每次操作唯一，重试沿用。",
                &["name", "markdown", "requestId"],
            );
            add(
                "replace_text",
                "仅按用户明确要求替换唯一匹配的原文。先读取最新 revision，保留其余内容。",
                &["id", "revision", "before", "markdown", "requestId"],
            );
            add("append_document","仅按明确续写指令追加 Markdown，包含所需换行。使用最近读取的 revision 和唯一 requestId。",&["id","revision","markdown","requestId"]);
        }
        for tool in &mut tools {
            let read = matches!(
                tool["name"].as_str(),
                Some("list_documents" | "read_document")
            );
            tool["annotations"] = json!({"readOnlyHint":read,"openWorldHint":false});
            if tool["name"] == "create_document" {
                tool["inputSchema"]["properties"]["iteration"] = json!({"type":"string","description":"仅用于 PRD，从 list_documents 返回的 iterations 中选择已有版本"});
            }
        }
        let mut result = json!({"tools":tools});
        files::register(&mut result, false);
        result
    }

    fn project_name(&self, db: &Connection) -> Result<String> {
        db.query_row("SELECT payload->>'title' FROM records WHERE kind='project' AND id=?1 AND coalesce(payload->>'enabled',1)<>0",[&self.project],|r|r.get(0)).map_err(|_|"授权项目不存在或已停用".into())
    }

    fn query(&self, db: &Connection, key: Option<&str>) -> Result<Value> {
        let title = self.project_name(db)?;
        let mut stmt=db.prepare("SELECT d.id,b.code,d.name,g.iteration,CASE WHEN ?3 IS NOT NULL THEN d.markdown END,d.prototype
    FROM documents d JOIN document_groups g ON g.document=d.id JOIN business_numbers b ON b.entity=d.id
    WHERE g.project=?1 AND b.prefix=?2 AND (?2='ME')=EXISTS(SELECT 1 FROM meeting_notes WHERE document=d.id)
    AND (?3 IS NULL OR d.id=?3 OR b.code=?3) ORDER BY b.code").map_err(error)?;
        let mut rows = stmt
            .query(params![self.project, self.prefix, key])
            .map_err(error)?;
        let mut list = vec![];
        while let Some(r) = rows.next().map_err(error)? {
            let get = |i: usize| r.get::<_, Option<String>>(i).map_err(error);
            let mut doc = json!({"id":get(0)?,"code":get(1)?,"name":get(2)?,"iteration":get(3)?});
            if key.is_some() {
                doc["markdown"] = json!(get(4)?);
                doc["prototype"] = json!(get(5)?);
                doc["revision"] = json!(library::digest(doc.to_string().as_bytes()));
                return Ok(doc);
            }
            list.push(doc);
        }
        if key.is_some() {
            return Err("授权范围内未找到文档".into());
        }
        let mut iterations = Vec::<String>::new();
        if self.prefix == "DO" {
            let mut versions=db.prepare("SELECT payload->>'version' AS version FROM records
            WHERE kind='requirement' AND payload->>'project'=?1 AND trim(payload->>'version')<>''
            UNION SELECT j.value->>'version' FROM preferences p,json_each(p.value) j
            WHERE p.key='projectIterationPlans' AND j.type='object' AND j.value->>'project'=?1 AND trim(j.value->>'version')<>'' ORDER BY 1").map_err(error)?;
            iterations = versions
                .query_map([&self.project], |row| row.get(0))
                .map_err(error)?
                .collect::<rusqlite::Result<_>>()
                .map_err(error)?;
        }
        Ok(json!({"project":title,"type":self.prefix,"documents":list,"iterations":iterations}))
    }

    fn call(&self, name: &str, a: &Value) -> Result<Value> {
        let db = Connection::open_with_flags(&self.path, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(error)?;
        match name {
            "list_documents" => return self.query(&db, None).map(public_documents),
            "read_document" => return self.query(&db, Some(field(a, "id")?)).map(public_documents),
            "create_document" | "append_document" | "replace_text" if self.write => {}
            _ => return Err("未授权的操作".into()),
        }
        self.project_name(&db)?;
        drop(db);
        let request = field(a, "requestId")?;
        let text = field(a, "markdown")?;
        let mut store = Store::open(self.path.clone())?;
        let tx = store
            .db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(error)?;
        self.project_name(&tx)?;
        tx.execute_batch("CREATE TABLE IF NOT EXISTS ai_requests(key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, document TEXT NOT NULL)").map_err(error)?;
        let key = library::digest(
            json!([self.project, self.prefix, request])
                .to_string()
                .as_bytes(),
        );
        let fp = library::digest(json!([name, a]).to_string().as_bytes());
        let prior: Option<(String, String)> = tx
            .query_row(
                "SELECT fingerprint,document FROM ai_requests WHERE key=?1",
                [&key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(error)?;
        let meeting = self.prefix == "ME";
        let (id, replay) = if let Some((prev, id)) = prior {
            if prev != fp {
                return Err("requestId 已用于不同操作".into());
            }
            (id, true)
        } else {
            let (id, title, body, original, group) = if name == "create_document" {
                let title = documents::document_name(field(a, "name")?)?;
                let filename = documents::markdown_copy_name(title).to_lowercase();
                let list = self.query(&tx, None)?;
                if let Some(version) = a.get("iteration") {
                    if meeting || !list["iterations"].as_array().unwrap().contains(version) {
                        return Err("请选择当前项目的已有迭代，会议纪要不支持绑定迭代".into());
                    }
                }
                for d in list["documents"].as_array().unwrap() {
                    if documents::markdown_copy_name(field(d, "name")?).to_lowercase() == filename {
                        return Err(format!("同名文档已存在，请读取 {}", d["code"]));
                    }
                }
                (
                    uuid::Uuid::new_v4().to_string(),
                    title.to_owned(),
                    text.to_owned(),
                    Value::Null,
                    json!({"project":self.project,"iteration":a["iteration"]}),
                )
            } else {
                let mut old = self.query(&tx, Some(field(a, "id")?))?;
                if field(a, "revision")? != old["revision"] {
                    return Err("修订冲突，请重新读取并确认差异".into());
                }
                old["meeting"] = json!(meeting);
                old["group"] = json!({"project":self.project,"iteration":old["iteration"]});
                (
                    field(&old, "id")?.to_owned(),
                    field(&old, "name")?.to_owned(),
                    {
                        let body = old["markdown"].as_str().unwrap();
                        if name == "replace_text" {
                            let before = field(a, "before")?;
                            if body.find(before).is_none()
                                || body.find(before) != body.rfind(before)
                            {
                                return Err("原文未找到或不唯一，请读取后提供更多上下文".into());
                            }
                            body.replacen(before, text, 1)
                        } else {
                            format!("{body}{text}")
                        }
                    },
                    old,
                    Value::Null,
                )
            };
            let draft=serde_json::from_value(json!({"id":id,"name":title,"markdown":body,"original":original,"meeting":meeting,"images":[],"group":group})).map_err(error)?;
            documents::persist_in(&tx, draft, None)?;
            tx.execute(
                "INSERT INTO ai_requests VALUES(?1,?2,?3)",
                params![key, fp, id],
            )
            .map_err(error)?;
            (id, false)
        };
        let mut result = self.query(&tx, Some(&id))?;
        result.as_object_mut().unwrap().remove("markdown");
        result["replay"] = json!(replay);
        tx.commit().map_err(error)?;
        if let Err(e) = library::refresh(&store, replay) {
            result["warning"] = json!(format!("数据库已保存，文件同步失败：{e}"));
        }
        Ok(public_documents(result))
    }
}

fn public_documents(mut value: Value) -> Value {
    fn present(doc: &mut Value) {
        if let Some(name) = doc["name"].as_str() {
            let filename = documents::markdown_copy_name(name);
            doc["filename"] = json!(filename);
            doc["mimeType"] = json!("text/markdown");
        }
    }
    if let Some(list) = value.get_mut("documents").and_then(Value::as_array_mut) {
        for doc in list {
            present(doc);
        }
    } else {
        present(&mut value);
    }
    value
}

// Explicit grants pin IDs. All-project grants resolve enabled projects on each call.
struct Server {
    session: Option<crate::ai_access::Session>,
    scopes: Vec<(String, Scope)>,
    routed: bool,
    workflow: bool,
    exports: RefCell<files::Exports>,
}
impl Server {
    fn tools(&self) -> Value {
        let mut result = if self.scopes[0].1.prefix.is_empty() {
            json!({"tools":[]})
        } else {
            self.scopes[0].1.tools()
        };
        if self.routed && (self.workflow || !self.scopes[0].1.prefix.is_empty()) {
            let tools = result["tools"].as_array_mut().unwrap();
            for t in tools.iter_mut() {
                let schema = &mut t["inputSchema"];
                schema["properties"]["project"] =
                    json!({"type":"string","description":"list_projects 返回的项目编号"});
                schema["properties"]["kind"] = json!({"type":"string","enum":["DO","ME"],"description":"DO 需求文档，ME 会议纪要"});
                schema["required"]
                    .as_array_mut()
                    .unwrap()
                    .extend([json!("project"), json!("kind")]);
            }
            tools.insert(0,json!({"name":"list_projects","description":"列出获授权的 EngDesign 项目与文档类型。同名项目按编号确认，普通讨论禁止写入。","inputSchema":{"type":"object","properties":{},"additionalProperties":false}}));
        }
        if self.session.as_ref().is_some_and(|s| s.inspirations()) {
            crate::inspirations::register(&mut result, self.scopes[0].1.write);
        }
        if self.workflow {
            workflow::register(&mut result, self.scopes[0].1.write);
            files::register(&mut result, true);
        }
        result
    }
    fn call(&self, name: &str, a: &Value) -> Result<Value> {
        let scope = &self.scopes[0].1;
        if name == "list_inspirations" || name.ends_with("_inspiration") {
            if !self.session.as_ref().is_some_and(|s| s.inspirations()) {
                return Err("未授权访问灵感".into());
            }
            let flags = if scope.write {
                OpenFlags::SQLITE_OPEN_READ_WRITE
            } else {
                OpenFlags::SQLITE_OPEN_READ_ONLY
            };
            let mut db = Connection::open_with_flags(&scope.path, flags).map_err(error)?;
            return crate::inspirations::call(&mut db, name, a, scope.write);
        }
        if scope.prefix.is_empty() && !self.workflow {
            return Err("未授权访问项目".into());
        }
        if !self.routed {
            return if files::document_supports(name) {
                files::document(&self.scopes[0].1, name, a, &mut self.exports.borrow_mut())
            } else {
                self.scopes[0].1.call(name, a)
            };
        }
        let all = self.session.as_ref().is_some_and(|s| s.all_projects());
        let template = &self.scopes[0].1;
        let db = Connection::open_with_flags(&template.path, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(error)?;
        let query="SELECT b.code,r.id,r.payload->>'title' FROM records r JOIN business_numbers b ON b.entity=r.id AND b.prefix='PR' WHERE r.kind='project' AND coalesce(r.payload->>'enabled',1)<>0";
        if name == "list_projects" {
            let kinds: Vec<_> = self
                .scopes
                .iter()
                .filter(|(code, s)| code == &self.scopes[0].0 && !s.prefix.is_empty())
                .map(|(_, s)| &s.prefix)
                .collect();
            let mut stmt = db
                .prepare(&format!("{query} ORDER BY b.code"))
                .map_err(error)?;
            let mut rows = stmt.query([]).map_err(error)?;
            let mut projects = vec![];
            while let Some(row) = rows.next().map_err(error)? {
                let code: String = row.get(0).map_err(error)?;
                let id: String = row.get(1).map_err(error)?;
                if all
                    || self
                        .scopes
                        .iter()
                        .any(|(c, s)| *c == code && s.project == id)
                {
                    let title: String = row.get(2).map_err(error)?;
                    projects.push(
                        json!({"code":code,"name":title,"kinds":kinds,"workflow":self.workflow}),
                    );
                }
            }
            return Ok(json!({"projects":projects}));
        }
        let code = field(a, "project")?;
        let project: String = db
            .query_row(&format!("{query} AND b.code=?1"), [code], |r| r.get(1))
            .map_err(|_| "项目不存在或已停用")?;
        let workflow = self.workflow && (workflow::supports(name) || files::record_supports(name));
        let kind = if workflow {
            None
        } else {
            Some(field(a, "kind")?)
        };
        let (_, base) = self
            .scopes
            .iter()
            .find(|(c, s)| {
                (all || (c == code && s.project == project)) && kind.is_none_or(|k| k == s.prefix)
            })
            .ok_or("项目或文档类型未授权")?;
        let scope = Scope {
            project,
            ..base.clone()
        };
        if workflow {
            if files::record_supports(name) {
                files::record(&scope, name, a, &mut self.exports.borrow_mut())
            } else {
                workflow::call(&scope, name, a)
            }
        } else if files::document_supports(name) {
            files::document(&scope, name, a, &mut self.exports.borrow_mut())
        } else {
            scope.call(name, a)
        }
    }
    fn respond(&self, r: Value) -> Option<Value> {
        let id = r.get("id")?;
        let p = &r["params"];
        let result = match r["method"].as_str()? {
            "initialize" => {
                let version = protocol_version(&p["protocolVersion"]);
                json!({"protocolVersion":version,"capabilities":{"tools":{}},"serverInfo":{"name":"engdesign","version":env!("CARGO_PKG_VERSION")}})
            }
            "ping" => json!({}),
            "tools/list" => self.tools(),
            "tools/call" => {
                let name = p["name"].as_str().unwrap_or_default();
                let args = &p["arguments"];
                let value = if let Some(session) = &self.session {
                    session.check().and_then(|_| {
                        let result = self.call(name, args);
                        if let Err(e) = session.record(name, args, &result) {
                            eprintln!("操作日志写入失败 {e}");
                        }
                        result
                    })
                } else {
                    self.call(name, args)
                };
                json!({"isError":value.is_err(),"content":[{"type":"text","text":value.map(|v|v.to_string()).unwrap_or_else(|e|e)}]})
            }
            _ => {
                return Some(
                    json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Method not found"}}),
                )
            }
        };
        Some(json!({"jsonrpc":"2.0","id":id,"result":result}))
    }
}

pub fn run() -> Result<()> {
    let args: Vec<_> = std::env::args().skip(2).collect();
    let session = if args.len() == 2 && args[0] == "--grant" {
        Some(crate::ai_access::Session::load(args[1].clone().into())?)
    } else {
        None
    };
    let args = session.as_ref().map(|s| s.args()).unwrap_or(args);
    if args.len() < 3
        || args[3..]
            .iter()
            .any(|v| !matches!(v.as_str(), "--write" | "--workflow"))
        || !(matches!(args[2].as_str(), "DO" | "ME" | "DO,ME")
            || (args[2].is_empty()
                && session.is_some()
                && (session.as_ref().is_some_and(|s| s.inspirations())
                    || args[3..].iter().any(|a| a == "--workflow"))))
    {
        return Err(
            "--mcp <资料库根目录> <项目编号或ID，多个用英文逗号分隔> DO|ME|DO,ME [--workflow] [--write]".into(),
        );
    }
    let base = PathBuf::from(&args[0]);
    let path = library::mcp_database(&base)?;
    let db = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(error)?;
    let mut scopes = vec![];
    for token in args[1].split(',') {
        let (project, code): (String, String) = if session
            .as_ref()
            .is_some_and(|s| s.all_projects())
        {
            (String::new(), String::new())
        } else {
            db.query_row("SELECT entity,code FROM business_numbers WHERE prefix='PR' AND (code=?1 OR entity=?1)",[token],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|_|"项目编号不存在")?
        };
        for prefix in args[2].split(',') {
            scopes.push((
                code.clone(),
                Scope {
                    path: path.clone(),
                    project: project.clone(),
                    prefix: prefix.into(),
                    write: args[3..].iter().any(|v| v == "--write"),
                },
            ));
        }
    }
    drop(db);
    let workflow = args[3..].iter().any(|v| v == "--workflow");
    let scope = Server {
        workflow,
        exports: RefCell::new(files::Exports::default()),
        routed: session.is_some() || workflow || scopes.len() > 1,
        scopes,
        session,
    };
    for line in std::io::stdin().lock().lines() {
        let reply = match serde_json::from_str(&line.map_err(error)?) {
            Ok(r) => scope.respond(r),
            Err(_) => Some(
                json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}),
            ),
        };
        if let Some(v) = reply {
            println!("{v}");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn protocol_negotiation_preserves_supported_versions_and_rejects_unknown_values() {
        for version in ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"] {
            assert_eq!(protocol_version(&json!(version)), version);
        }
        for invalid in [json!(null), json!(17), json!(""), json!("2099-01-01")] {
            assert_eq!(protocol_version(&invalid), "2025-06-18");
        }
    }

    #[test]
    fn scoped_document_round_trip() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("数据库/业务数据.sqlite");
        let store = Store::open(path.clone()).unwrap();
        for id in ["p", "q"] {
            store
                .db
                .execute(
                    "INSERT INTO records VALUES(?1,'project',?2,NULL)",
                    params![id, json!({"title":id}).to_string()],
                )
                .unwrap();
        }
        drop(store);
        let mut s = Scope {
            path,
            project: "p".into(),
            prefix: "DO".into(),
            write: false,
        };
        let create = json!({"name":"采购方案","markdown":"# 方案","requestId":"1"});
        assert!(s.call("create_document", &create).is_err());
        s.write = true;
        let doc = s.call("create_document", &create).unwrap();
        assert_eq!(s.call("create_document", &create).unwrap()["replay"], true);
        let mut append = json!({"id":doc["code"],"revision":doc["revision"],"markdown":"\n验收","requestId":"2"});
        s.call("append_document", &append).unwrap();
        assert_eq!(s.call("append_document", &append).unwrap()["replay"], true);
        append["requestId"] = json!("3");
        assert!(s.call("append_document", &append).is_err());
        let read = json!({"id":doc["id"]});
        assert_eq!(
            s.call("read_document", &read).unwrap()["markdown"],
            "# 方案\n验收"
        );
        assert_eq!(
            std::fs::read_to_string(temp.path().join("文档/PRD/p/采购方案.md")).unwrap(),
            "# 方案\n验收"
        );
        s.project = "q".into();
        assert!(s.call("read_document", &read).is_err());
        s.project = "p".into();
        s.prefix = "ME".into();
        assert!(s.call("read_document", &read).is_err());
        assert!(s.call("create_document", &create).unwrap()["code"]
            .as_str()
            .unwrap()
            .starts_with("ME"));
    }
}

#[test]
#[ignore = "requires cargo build, python3 and the Codex CLI"]
fn client_interop() {
    let tmp = tempfile::tempdir().unwrap();
    let store = Store::open(tmp.path().join(crate::library::DATABASE)).unwrap();
    for id in ["p", "q", "private"] {
        store
            .db
            .execute(
                "INSERT INTO records VALUES(?1,'project',?2,NULL)",
                params![id, json!({"title":id}).to_string()],
            )
            .unwrap();
    }
    store
        .db
        .execute(
            "INSERT INTO preferences VALUES('projectIterationPlans',?1)",
            [json!([{"project":"p","version":"V1"},{"project":"q","version":"V2"}]).to_string()],
        )
        .unwrap();
    // The fixture is fully committed before Python validates it read-only.
    // In WAL mode some system SQLite builds cannot open a closed database
    // read-only until the WAL/SHM sidecars exist. Use DELETE only for this
    // disposable fixture; the MCP writer opens it in WAL mode as usual.
    store
        .db
        .execute_batch("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;")
        .unwrap();
    drop(store);
    let exe = std::env::current_exe()
        .unwrap()
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .join(format!("almanac-desktop{}", std::env::consts::EXE_SUFFIX));
    let status = std::process::Command::new("python3")
        .arg("../test/mcp_interop.py")
        .arg(exe)
        .arg(tmp.path())
        .status()
        .unwrap();
    assert!(status.success());
}

pub(crate) fn undo_append(store: &mut Store, undo: &Value) -> Result<()> {
    if json!(library::root(store)) != undo["root"] {
        return Err("此操作属于其他资料库".into());
    }
    let tx = store
        .db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(error)?;
    let id = field(undo, "id")?;
    let project: String = tx
        .query_row(
            "SELECT project FROM document_groups WHERE document=?1",
            [id],
            |r| r.get(0),
        )
        .map_err(error)?;
    let s = Scope {
        project,
        path: store.path.clone(),
        prefix: field(undo, "kind")?.into(),
        write: false,
    };
    let doc = s.query(&tx, Some(id))?;
    if doc["revision"] != undo["revision"] {
        return Err("文档已变化，无法撤销本次续写".into());
    }
    let mut body = field(&doc, "markdown")?.to_owned();
    let n = undo["bytes"].as_u64().ok_or("撤销记录无效")? as usize;
    let end = body
        .len()
        .checked_sub(n)
        .filter(|i| body.is_char_boundary(*i))
        .ok_or("撤销范围无效")?;
    body.truncate(end);
    tx.execute(
        "UPDATE documents SET markdown=?2,updated_at=unixepoch() WHERE id=?1",
        params![id, body],
    )
    .map_err(error)?;
    tx.commit().map_err(error)
}

#[test]
fn undo_only_unchanged_append() {
    let tmp = tempfile::tempdir().unwrap();
    let mut store = Store::open(tmp.path().join("数据库/业务数据.sqlite")).unwrap();
    store
        .db
        .execute(
            "INSERT INTO records VALUES('p','project',?1,NULL)",
            [json!({"title":"测试"}).to_string()],
        )
        .unwrap();
    let scope = Scope {
        project: "p".into(),
        path: store.path.clone(),
        prefix: "DO".into(),
        write: true,
    };
    let doc = scope
        .call(
            "create_document",
            &json!({"name":"测试","markdown":"原文","requestId":"a"}),
        )
        .unwrap();
    let append = |r: &Value, key: &str| {
        scope
            .call(
                "append_document",
                &json!({"id":doc["id"],"revision":r["revision"],"markdown":"新增","requestId":key}),
            )
            .unwrap()
    };
    let first = append(&doc, "b");
    let mut undo = json!({"root":library::root(&store),"id":doc["id"],"revision":first["revision"],"bytes":"新增".len(),"kind":"DO"});
    let second = append(&first, "c");
    assert!(undo_append(&mut store, &undo).is_err());
    undo["revision"] = second["revision"].clone();
    undo_append(&mut store, &undo).unwrap();
    library::refresh(&store, false).unwrap();
    assert_eq!(
        std::fs::read_to_string(tmp.path().join("文档/PRD/测试/测试.md")).unwrap(),
        "原文新增"
    );
    assert!(undo_append(&mut store, &undo).is_err());
}
