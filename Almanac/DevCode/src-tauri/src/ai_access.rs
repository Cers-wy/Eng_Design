use crate::{access, error, library, Result, Store};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::Manager;

const ENTRY: &str = if cfg!(debug_assertions) {
    "engdesign_dev"
} else {
    "engdesign"
};
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Grant {
    root: PathBuf,
    #[serde(default)]
    all_projects: bool,
    projects: Vec<String>,
    kinds: String,
    workflow: bool,
    #[serde(default)]
    inspirations: bool,
    write: bool,
    generation: String,
}
#[derive(Deserialize)]
pub struct Selection {
    kinds: String,
    workflow: bool,
    #[serde(default)]
    inspirations: bool,
    write: bool,
}
fn read(path: &Path) -> Result<Option<String>> {
    match fs::read_to_string(path) {
        Ok(data) => Ok(Some(data)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(error(e)),
    }
}
fn current(path: &Path) -> Result<Option<Grant>> {
    read(path)?
        .map(|s| serde_json::from_str(&s).map_err(|_| "授权文件异常，请撤销后重新配置".to_owned()))
        .transpose()
}
pub struct Session {
    file: PathBuf,
    grant: Grant,
}
impl Session {
    pub fn load(file: PathBuf) -> Result<Self> {
        let grant = current(&file)?.ok_or("连接尚未授权或已撤销")?;
        let session = Self { file, grant };
        session.check()?;
        Ok(session)
    }
    pub fn check(&self) -> Result<()> {
        let pointer = self.file.with_file_name("library.json");
        let root: PathBuf =
            serde_json::from_str(&read(&pointer)?.ok_or("资料库位置不可用")?).map_err(error)?;
        if root.canonicalize().map_err(error)? != self.grant.root
            || current(&self.file)?.as_ref() != Some(&self.grant)
        {
            return Err("授权已变更，请刷新客户端连接".into());
        }
        Ok(())
    }
    pub fn inspirations(&self) -> bool {
        self.grant.inspirations
    }
    pub fn all_projects(&self) -> bool {
        self.grant.all_projects
    }
    pub fn args(&self) -> Vec<String> {
        let mut args = vec![
            self.grant.root.to_string_lossy().into_owned(),
            self.grant.projects.join(","),
            self.grant.kinds.clone(),
        ];
        if self.grant.workflow {
            args.push("--workflow".into());
        }
        if self.grant.write {
            args.push("--write".into());
        }
        args
    }
    pub fn record(&self, name: &str, args: &Value, result: &Result<Value>) -> Result<()> {
        let db = history(&self.file)?;
        let code = |v: &str| {
            if v.len() == 12 && v.bytes().all(|c| c.is_ascii_alphanumeric()) {
                v.to_owned()
            } else {
                String::new()
            }
        };
        let target = result
            .as_ref()
            .ok()
            .and_then(|r| {
                r["code"]
                    .as_str()
                    .or(r["target"].as_str())
                    .or(r["document"].as_str())
                    .or(r["record"].as_str())
            })
            .unwrap_or("");
        let undo = result
            .as_ref()
            .ok()
            .filter(|r| name == "append_document" && r["replay"] == false)
            .map(|r| {
                json!({
            "root":self.grant.root,"id":r["id"],"kind":args["kind"],"revision":r["revision"],
            "bytes":args["markdown"].as_str().unwrap_or("").len()
        }).to_string()
            });
        db.execute(
            "INSERT INTO events(client,action,project,target,ok,undo) VALUES(?1,?2,?3,?4,?5,?6)",
            rusqlite::params![
                self.file.file_name().unwrap().to_string_lossy(),
                name.chars().take(48).collect::<String>(),
                code(args["project"].as_str().unwrap_or("")),
                code(target),
                result.is_ok(),
                undo
            ],
        )
        .map_err(error)?;
        db.execute(
            "DELETE FROM events WHERE rowid <= (SELECT max(rowid)-200 FROM events)",
            [],
        )
        .map_err(error)?;
        Ok(())
    }
}
fn history(file: &Path) -> Result<Connection> {
    let db = Connection::open(file.with_file_name("AI操作记录.sqlite")).map_err(error)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS events(client TEXT,action TEXT,project TEXT,target TEXT,ok INTEGER,undo TEXT,at TEXT DEFAULT(datetime('now','localtime')))").map_err(error)?;
    Ok(db)
}
struct Client {
    codex: bool,
    config: PathBuf,
    file: PathBuf,
    exe: PathBuf,
}
impl Client {
    fn new(home: &Path, dir: &Path, client: &str, exe: PathBuf) -> Result<Self> {
        let config = match client {
            "codex" => home.join(".codex/config.toml"),
            "antigravity" => home.join(".gemini/config/mcp_config.json"),
            _ => return Err("未知客户端".into()),
        };
        Ok(Self {
            codex: client == "codex",
            config,
            file: dir.join(format!("AI授权-{client}.json")),
            exe,
        })
    }
    // Only manage the entry whose arguments point at this exact grant.
    fn patch(&self, raw: &str, remove: bool) -> Result<(bool, String)> {
        let args = json!(["--mcp", "--grant", self.file]);
        let conflict = "同名连接由其他配置管理，已保留原配置";
        if self.codex {
            use toml_edit::{value, Array, DocumentMut, Item, Table};
            let mut doc = raw
                .parse::<DocumentMut>()
                .map_err(|_| "Codex 配置格式异常，未覆盖")?;
            if !doc.contains_key("mcp_servers") {
                doc["mcp_servers"] = Item::Table(Table::new());
            }
            let servers = doc["mcp_servers"]
                .as_table_mut()
                .ok_or("无法安全合并 Codex 配置")?;
            let exists = servers.contains_key(ENTRY);
            if let Some(item) = servers.get(ENTRY) {
                let old = item.get("args").and_then(Item::as_array).ok_or(conflict)?;
                if old.len() != 3
                    || old
                        .iter()
                        .enumerate()
                        .any(|(i, v)| v.as_str() != args[i].as_str())
                {
                    return Err(conflict.into());
                }
            }
            if remove {
                servers.remove(ENTRY);
            } else {
                let mut arr = Array::new();
                for v in args.as_array().unwrap() {
                    arr.push(v.as_str().ok_or("配置路径无效")?);
                }
                let mut entry = servers
                    .get(ENTRY)
                    .and_then(Item::as_table)
                    .cloned()
                    .unwrap_or_else(Table::new);
                entry["command"] = value(self.exe.to_str().ok_or("应用路径无效")?);
                entry["args"] = value(arr);
                servers.insert(ENTRY, Item::Table(entry));
            }
            Ok((exists, doc.to_string()))
        } else {
            let mut doc: Value =
                serde_json::from_str(raw).map_err(|_| "Antigravity 配置格式异常，未覆盖")?;
            let servers = doc
                .as_object_mut()
                .ok_or("配置格式异常")?
                .entry("mcpServers")
                .or_insert(json!({}))
                .as_object_mut()
                .ok_or("无法安全合并 Antigravity 配置")?;
            let exists = servers.contains_key(ENTRY);
            if servers.get(ENTRY).is_some_and(|v| v["args"] != args) {
                return Err(conflict.into());
            }
            if remove {
                servers.remove(ENTRY);
            } else {
                let entry = servers.entry(ENTRY).or_insert(json!({}));
                entry["command"] = json!(self.exe);
                entry["args"] = args;
            }
            Ok((exists, serde_json::to_string_pretty(&doc).map_err(error)?))
        }
    }
    fn raw(&self) -> Result<String> {
        Ok(read(&self.config)?.unwrap_or_else(|| {
            if self.codex {
                String::new()
            } else {
                "{}".into()
            }
        }))
    }
    fn apply(&self, grant: Option<Grant>) -> Result<()> {
        if grant.is_none() && self.file.try_exists().map_err(error)? {
            fs::remove_file(&self.file).map_err(error)?;
        }
        let raw = self.raw()?;
        let (exists, next) = self.patch(&raw, grant.is_none())?;
        if !exists && grant.is_none() {
            return Ok(());
        }
        if raw != next {
            let parent = self.config.parent().unwrap();
            fs::create_dir_all(parent).map_err(error)?;
            let dest = if self.config.is_symlink() {
                self.config.canonicalize().map_err(error)?
            } else {
                self.config.clone()
            };
            if self.raw()? != raw {
                return Err("客户端配置已变化，请重新加载".into());
            }
            library::atomic(&dest, next.as_bytes())?;
        }
        if let Some(g) = grant {
            library::atomic(&self.file, &serde_json::to_vec_pretty(&g).map_err(error)?)?;
        }
        Ok(())
    }
    fn undo(&self, store: &mut Store, event: i64) -> Result<()> {
        let db = history(&self.file)?;
        let raw: String = db
            .query_row(
                "SELECT undo FROM events WHERE rowid=?1 AND client=?2 AND action='append_document'",
                rusqlite::params![event, self.file.file_name().unwrap().to_string_lossy()],
                |r| r.get(0),
            )
            .map_err(|_| "撤销记录不存在")?;
        crate::mcp::undo_append(store, &serde_json::from_str(&raw).map_err(error)?)?;
        db.execute(
            "UPDATE events SET undo=NULL,action='undone_append' WHERE rowid=?1",
            [event],
        )
        .map_err(error)?;
        Ok(())
    }
    fn info(&self, store: &Store) -> Result<Value> {
        let root = library::root(store);
        let grant = current(&self.file)?;
        let managed = self.raw().and_then(|v| self.patch(&v, true).map(|v| v.0));
        let active = grant.as_ref().is_some_and(|g| g.root == root) && matches!(managed, Ok(true));
        let mut events = vec![];
        if self.file.with_file_name("AI操作记录.sqlite").exists() {
            let db = history(&self.file)?;
            let mut stmt=db.prepare("SELECT at,action,project,target,ok,CASE WHEN undo IS NOT NULL THEN rowid END FROM events WHERE client=?1 ORDER BY rowid DESC LIMIT 20").map_err(error)?;
            events=stmt.query_map([self.file.file_name().unwrap().to_string_lossy()],|r|Ok(json!({"time":r.get::<_,String>(0)?,"action":r.get::<_,String>(1)?,"project":r.get::<_,String>(2)?,"target":r.get::<_,String>(3)?,"ok":r.get::<_,bool>(4)?,"undo":r.get::<_,Option<i64>>(5)?}))).map_err(error)?.collect::<rusqlite::Result<Vec<_>>>().map_err(error)?;
        }
        Ok(
            json!({"root":root,"config":self.config,"grant":grant,"active":active,"problem":managed.err(),"events":events,"entry":ENTRY,"command":self.exe,"args":["--mcp","--grant",self.file]}),
        )
    }
}
fn grant(store: &Store, selection: Selection) -> Result<Grant> {
    if !(matches!(selection.kinds.as_str(), "DO" | "ME" | "DO,ME")
        || ((selection.workflow || selection.inspirations) && selection.kinds.is_empty()))
    {
        return Err("请选择访问范围".into());
    }
    Ok(Grant {
        root: library::root(store).into(),
        all_projects: true,
        projects: Vec::new(),
        kinds: selection.kinds,
        write: selection.write,
        workflow: selection.workflow,
        inspirations: selection.inspirations,
        generation: uuid::Uuid::new_v4().to_string(),
    })
}
#[tauri::command]
pub async fn ai_connection(
    app: tauri::AppHandle,
    client: String,
    action: String,
    selection: Option<Selection>,
    event: Option<i64>,
) -> Result<Value> {
    let home = app.path().home_dir().map_err(error)?;
    access(app, move |store| {
        let c = Client::new(
            &home,
            &store.config_dir,
            &client,
            std::env::current_exe().map_err(error)?,
        )?;
        match action.as_str() {
            "save" => c.apply(Some(grant(store, selection.ok_or("缺少授权范围")?)?))?,
            "revoke" => c.apply(None)?,
            "undo" => c.undo(store, event.ok_or("请选择操作")?)?,
            "inspect" => {}
            _ => return Err("未知操作".into()),
        }
        c.info(store)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn managed_clients_preserve_other_servers_and_revoke_live_sessions() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path();
        let config = home.join("app");
        let store = library::start(&config, home.join("业务库")).unwrap();
        store
            .db
            .execute(
                "INSERT INTO records VALUES('p','project',?1,NULL)",
                [json!({"title":"模拟项目"}).to_string()],
            )
            .unwrap();
        for name in ["codex", "antigravity"] {
            let c = Client::new(home, &config, name, home.join("EngDesign 开发版")).unwrap();
            fs::create_dir_all(c.config.parent().unwrap()).unwrap();
            let initial = if c.codex {
                "# retain\n[mcp_servers.previous]\ncommand='other'\n"
            } else {
                r#"{"mcpServers":{"previous":{"command":"other"}}}"#
            };
            fs::write(&c.config, initial).unwrap();
            let make = |write| {
                grant(
                    &store,
                    Selection {
                        kinds: "DO,ME".into(),
                        workflow: true,
                        inspirations: false,
                        write,
                    },
                )
                .unwrap()
            };
            assert_eq!(c.info(&store).unwrap()["active"], false);
            c.apply(Some(make(false))).unwrap();
            assert_eq!(c.info(&store).unwrap()["active"], true);
            let first = Session::load(c.file.clone()).unwrap();
            assert!(first.all_projects());
            assert!(!first.args().contains(&"--write".to_string()));
            c.apply(Some(make(true))).unwrap();
            assert!(first.check().is_err());
            let second = Session::load(c.file.clone()).unwrap();
            second
                .record(
                    "list_documents",
                    &json!({"project":"PR2026120001","markdown":"private"}),
                    &Ok(json!({})),
                )
                .unwrap();
            let info = c.info(&store).unwrap();
            assert_eq!(info["events"][0]["action"], "list_documents");
            assert!(!info["events"].to_string().contains("private"));
            c.apply(None).unwrap();
            assert!(second.check().is_err());
            let raw = c.raw().unwrap();
            assert!(raw.contains("previous") && raw.contains("other") && !raw.contains(ENTRY));
            if c.codex {
                assert!(raw.contains("# retain"));
            }
            let conflict = if c.codex {
                format!("[mcp_servers.{ENTRY}]\ncommand='not-ours'")
            } else {
                json!({"mcpServers":{(ENTRY):{"command":"not-ours"}}}).to_string()
            };
            fs::write(&c.config, &conflict).unwrap();
            assert!(c.apply(Some(make(true))).is_err());
            assert_eq!(c.raw().unwrap(), conflict);
        }
    }
}
