use crate::{error, Result};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use std::sync::OnceLock;
use uuid::Uuid;

fn defaults() -> &'static [Value] {
    static ROWS: OnceLock<Vec<Value>> = OnceLock::new();
    ROWS.get_or_init(|| {
        serde_json::from_str(include_str!("inspiration-defaults.json"))
            .expect("bundled inspirations")
    })
}

pub fn register(result: &mut Value, write: bool) {
    let tools = result["tools"].as_array_mut().unwrap();
    for (name, description, required) in [
        (
            "list_inspirations",
            "列出资料库灵感摘要。deleted 为 true 时列出回收站。",
            vec![],
        ),
        (
            "read_inspiration",
            "读取灵感的 HTML、设计解析与 revision。",
            vec!["id"],
        ),
        (
            "create_inspiration",
            "新建灵感。html 支持静态 HTML 与内联 CSS，analysis 为 Markdown 设计解析。",
            vec!["title", "kind", "html"],
        ),
        (
            "update_inspiration",
            "仅传入要修改的字段。analysis 可单独编辑或传空串清除。替换内置 HTML 后使用静态预览。",
            vec!["id", "revision"],
        ),
        (
            "delete_inspiration",
            "将指定版本的灵感移入回收站。",
            vec!["id", "revision"],
        ),
        (
            "restore_inspiration",
            "从回收站恢复指定版本的灵感。",
            vec!["id", "revision"],
        ),
    ] {
        let read_only = matches!(name, "list_inspirations" | "read_inspiration");
        if !write && !read_only {
            continue;
        }
        let mut properties = json!({});
        for field in &required {
            properties[*field] = json!({"type":"string"});
        }
        if name == "list_inspirations" {
            properties["deleted"] = json!({"type":"boolean"});
        }
        if matches!(name, "create_inspiration" | "update_inspiration") {
            for field in ["title", "description", "html", "analysis"] {
                properties[field] = json!({"type":"string"});
            }
            properties["kind"] = json!({"enum":["页面","组件"],"type":"string"});
        }
        tools.push(json!({"name":name,"description":description,"annotations":{"readOnlyHint":read_only,"destructiveHint":name=="delete_inspiration","openWorldHint":false},"inputSchema":{"type":"object","properties":properties,"required":required,"additionalProperties":false}}));
    }
}

fn exists(db: &Connection) -> Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='inspirations')",
        [],
        |r| r.get(0),
    )
    .map_err(error)
}
fn read(db: &Connection, id: &str) -> Result<Value> {
    if exists(db)? {
        let payload: Option<String> = db
            .query_row("SELECT payload FROM inspirations WHERE id=?", [id], |r| {
                r.get(0)
            })
            .optional()
            .map_err(error)?;
        if let Some(payload) = payload {
            return serde_json::from_str(&payload).map_err(error);
        }
    }
    defaults()
        .iter()
        .find(|v| v["id"] == id)
        .cloned()
        .ok_or_else(|| "灵感不存在".into())
}

// Only overrides and custom entries are stored. Keep the original gallery order.
fn list(db: &Connection, deleted: Option<bool>, known: &Value) -> Result<Value> {
    let mut rows: Vec<Value> = defaults()
        .iter()
        .map(|row| {
            if known[row["id"].as_str().unwrap()] == row["revision"] {
                row["id"].clone()
            } else {
                row.clone()
            }
        })
        .collect();
    if exists(db)? {
        // A catalog refresh only copies the bodies of changed items across SQLite and IPC.
        let mut stmt = db
            .prepare("SELECT id, revision, payload FROM inspirations ORDER BY rowid")
            .map_err(error)?;
        let mut query = stmt.query([]).map_err(error)?;
        while let Some(record) = query.next().map_err(error)? {
            let id: String = record.get(0).map_err(error)?;
            let revision: String = record.get(1).map_err(error)?;
            let row = if known[&id] == revision {
                json!(id)
            } else {
                let payload: String = record.get(2).map_err(error)?;
                serde_json::from_str(&payload).map_err(error)?
            };
            if let Some(index) = defaults().iter().position(|v| v["id"] == id) {
                rows[index] = row;
            } else {
                rows.push(row);
            }
        }
    }
    if let Some(deleted) = deleted {
        rows.retain(|v| v["deleted"] == deleted);
        for v in &mut rows {
            let fields = v.as_object_mut().unwrap();
            fields.remove("html");
            fields.remove("analysis");
        }
    }
    Ok(json!({"items":rows}))
}

pub fn call(db: &mut Connection, name: &str, a: &Value, write: bool) -> Result<Value> {
    if name == "list_inspirations" {
        return list(
            db,
            Some(a["deleted"].as_bool().unwrap_or(false)),
            &Value::Null,
        );
    }
    let create = name == "create_inspiration";
    let id = if create {
        Uuid::new_v4().to_string()
    } else {
        a["id"].as_str().ok_or("缺少灵感 ID")?.to_owned()
    };
    if name == "read_inspiration" {
        return read(db, &id);
    }
    if !write {
        return Err("未授权写入灵感".into());
    }
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(error)?;
    let mut row = if create {
        json!({"id":id,"deleted":false,"description":"","analysis":""})
    } else {
        let row = read(&tx, &id)?;
        if row["revision"] != a["revision"] {
            return Err("灵感已变更，请重新读取后再操作".into());
        }
        if (row["deleted"] == true) != (name == "restore_inspiration") {
            return Err("灵感状态不允许此操作".into());
        }
        row
    };
    match name {
        "delete_inspiration" => row["deleted"] = json!(true),
        "restore_inspiration" => row["deleted"] = json!(false),
        "update_inspiration" | "create_inspiration" => {
            let mut changed = false;
            for (field, limit) in [
                ("title", 120),
                ("description", 500),
                ("kind", 2),
                ("html", 200000),
                ("analysis", 50000),
            ] {
                if let Some(value) = a.get(field) {
                    let text = value.as_str().ok_or("灵感字段必须为文本")?;
                    let text = if field == "title" { text.trim() } else { text };
                    if text.chars().count() > limit {
                        return Err(format!("{field} 不能超过 {limit} 字符"));
                    }
                    changed |= row[field] != text;
                    row[field] = json!(text);
                }
            }
            if !matches!(row["kind"].as_str(), Some("页面" | "组件"))
                || ["title", "html"]
                    .iter()
                    .any(|k| row[*k].as_str().unwrap_or("").trim().is_empty())
            {
                return Err("请填写灵感名称、类型和 HTML 内容".into());
            }
            if !changed {
                return Err("没有可保存的变更".into());
            }
        }
        _ => return Err("不支持的灵感操作".into()),
    }
    row["revision"] = json!(Uuid::new_v4());
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS inspirations(id TEXT PRIMARY KEY,revision TEXT NOT NULL,payload TEXT NOT NULL)",
    )
    .map_err(error)?;
    tx.execute("INSERT INTO inspirations(id,revision,payload) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,payload=excluded.payload",params![id,row["revision"].as_str(),row.to_string()]).map_err(error)?;
    tx.commit().map_err(error)?;
    Ok(json!({"id":id,"revision":row["revision"],"deleted":row["deleted"]}))
}

#[tauri::command]
pub async fn inspiration(app: tauri::AppHandle, action: String, args: Value) -> Result<Value> {
    crate::access(app, move |store| {
        if action == "sync" {
            list(&store.db, None, &args)
        } else {
            call(&mut store.db, &action, &args, true)
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gallery_sync_retains_builtin_html_and_supports_clearing_analysis() {
        let mut db = Connection::open_in_memory().unwrap();
        let initial = list(&db, None, &json!({})).unwrap();
        let first = &initial["items"][0];
        let mut known = json!({});
        for row in initial["items"].as_array().unwrap() {
            known[row["id"].as_str().unwrap()] = row["revision"].clone();
        }
        let edit = json!({"id":first["id"],"revision":first["revision"],"analysis":""});
        let saved = call(&mut db, "update_inspiration", &edit, true).unwrap();
        assert!(call(&mut db, "update_inspiration", &edit, true).is_err());
        let diff = list(&db, None, &known).unwrap();
        assert_eq!(diff["items"][0]["html"], first["html"]);
        assert_eq!(diff["items"][0]["analysis"], "");
        assert_eq!(diff["items"][1], initial["items"][1]["id"]);
        known[first["id"].as_str().unwrap()] = saved["revision"].clone();
        assert_eq!(list(&db, None, &known).unwrap()["items"][0], first["id"]);
        let removed = call(&mut db, "delete_inspiration", &saved, true).unwrap();
        assert!(call(&mut db, "update_inspiration", &removed, true).is_err());
        call(&mut db, "restore_inspiration", &removed, true).unwrap();
        assert_eq!(
            call(&mut db, "read_inspiration", &removed, false).unwrap()["analysis"],
            ""
        );
    }
}
