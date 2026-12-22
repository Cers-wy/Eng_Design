use crate::store::{error, restore_snapshot, Result, Store};
use crate::{library, package};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::MAIN_DB;
use std::{
    fs,
    io::{self, Read, Write},
    path::Path,
    process::{Command, Stdio},
};
use tauri::Url;

const BRANCH: &str = "refs/heads/main";
const SNAPSHOT: &str = "业务数据.sqlite";
const TREE: &str = "EngDesign-data";
const REMOTE_SNAPSHOT: &str = "almanac/almanac.sqlite";
const SYNC_LIMIT: u64 = 95 * 1024 * 1024;

struct Repository<'a> {
    directory: &'a Path,
    remote: &'a str,
    auth: Option<String>,
    protocol: &'a str,
}

impl Repository<'_> {
    fn command(&self, args: &[&str]) -> Command {
        let mut git = Command::new("git");
        git.current_dir(self.directory)
            .env_remove("GIT_DIR")
            .env_remove("GIT_WORK_TREE")
            .env_remove("GIT_INDEX_FILE")
            .env_remove("GIT_CONFIG_PARAMETERS")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env(
                "GIT_CONFIG_GLOBAL",
                if cfg!(windows) { "NUL" } else { "/dev/null" },
            )
            .env("LC_ALL", "C")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env(
                "GIT_CONFIG_COUNT",
                if self.auth.is_some() { "1" } else { "0" },
            )
            .env("GIT_ALLOW_PROTOCOL", self.protocol)
            .args([
                "-c",
                "http.followRedirects=false",
                "-c",
                "http.lowSpeedLimit=1",
                "-c",
                "http.lowSpeedTime=30",
                "-c",
                "credential.helper=",
                "-c",
                "user.name=EngDesign",
                "-c",
                "user.email=almanac@localhost",
            ])
            .args(args)
            .stdin(Stdio::null());
        if let Some(auth) = &self.auth {
            git.env("GIT_CONFIG_KEY_0", "http.extraHeader")
                .env("GIT_CONFIG_VALUE_0", auth);
        }
        git
    }

    fn run(&self, args: &[&str], failure: &str) -> Result<String> {
        // Only retry reads. A disconnected push may already have reached the server.
        for attempt in 1..=2 {
            let output = self
                .command(args)
                .output()
                .map_err(|e| format!("{failure} · {}", error(e)))?;
            if output.status.success() {
                return Ok(String::from_utf8_lossy(&output.stdout).trim().into());
            }
            // Never log raw stderr: it may contain server messages or credentials.
            let stderr = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();
            let has = |words: &[&str]| words.iter().any(|word| stderr.contains(word));
            let transient = has(&[
                "timed out",
                "connection reset",
                "could not resolve",
                "early eof",
                "failed to connect",
                "curl 92",
                "error: 502",
                "error: 503",
                "error: 504",
                "unexpected disconnect",
            ]);
            let reason = if has(&["couldn't find remote ref"]) {
                "远端分支不存在"
            } else if has(&["authentication failed", "403", "401", "permission denied"]) {
                "身份验证或权限错误"
            } else if has(&["certificate"]) {
                "证书验证失败"
            } else if has(&["rejected", "non-fast-forward"]) {
                "远端拒绝更新"
            } else if transient {
                "网络连接异常"
            } else {
                "Git 命令失败"
            };
            let detail = format!(
                "{} · {} · {} · 第{}次",
                args[0], output.status, reason, attempt
            );
            eprintln!("EngDesign Git {detail}");
            if attempt == 1 && transient && args[0] == "fetch" {
                std::thread::sleep(std::time::Duration::from_millis(450));
                continue;
            }
            return Err(format!("{failure}（{detail}）"));
        }
        unreachable!()
    }

    fn fetch(&self) -> Result<Option<String>> {
        self.run(&["init", "--quiet"], "无法初始化本地 Git 工作区")?;
        // Fetch directly on the common path, avoiding an extra network round trip.
        if let Err(err) = self.run(
            &[
                "fetch",
                "--quiet",
                "--no-tags",
                "--depth=1",
                self.remote,
                BRANCH,
            ],
            "无法读取远端 main 分支",
        ) {
            if err.contains("远端分支不存在")
                && self
                    .run(
                        &["ls-remote", "--refs", self.remote, BRANCH],
                        "无法确认远端分支",
                    )?
                    .is_empty()
            {
                return Ok(None);
            }
            return Err(err);
        }
        self.run(&["rev-parse", "FETCH_HEAD"], "远端版本无效")
            .map(Some)
    }

    fn snapshot_blob(&self, head: &str) -> Result<Option<String>> {
        let tree = self.run(&["ls-tree", head, "--", TREE], "无法检查数据目录")?;
        if !tree.is_empty() {
            let parts: Vec<_> = tree.split_whitespace().collect();
            if let ["040000", "tree", oid, TREE] = parts.as_slice() {
                self.run(
                    &["cat-file", "-e", &format!("{oid}:{}", package::LIST)],
                    "数据目录已被占用或清单缺失",
                )?;
                return Ok(Some(format!("tree:{oid}")));
            }
            return Err("数据目录已被占用".into());
        }
        let entry = self.run(
            &["ls-tree", head, "--", REMOTE_SNAPSHOT],
            "无法检查远端快照",
        )?;
        if entry.is_empty() {
            return Ok(None);
        }
        let mut parts = entry.split_whitespace();
        match (parts.next(), parts.next(), parts.next(), parts.next()) {
            (Some("100644" | "100755"), Some("blob"), Some(blob), Some(REMOTE_SNAPSHOT)) => {
                Ok(Some(blob.to_owned()))
            }
            _ => Err("main 分支的 EngDesign 快照路径已被其他内容占用，未修改仓库".into()),
        }
    }

    fn upload(&self, base: Option<&str>) -> Result<String> {
        if let Some(base) = base {
            self.run(&["read-tree", base], "无法保留 main 分支的现有文件")?;
        }
        let base_dir = self.directory.join("stage");
        let files = package::pack(&base_dir)?;
        self.run(
            &[
                "rm",
                "--cached",
                "-r",
                "--ignore-unmatch",
                "--",
                TREE,
                REMOTE_SNAPSHOT,
            ],
            "无法更新旧快照",
        )?;
        for path in files.keys() {
            if path.split('/').any(|v| v.eq_ignore_ascii_case(".git")) {
                return Err("原型中存在 Git 内部路径".into());
            }
            if fs::metadata(base_dir.join(path)).map_err(error)?.len() > SYNC_LIMIT {
                return Err(format!("单个文件超过 95 MB：{path}"));
            }
            let blob = self.run(
                &[
                    "hash-object",
                    "--no-filters",
                    "-w",
                    "--",
                    &format!("stage/{path}"),
                ],
                "无法写入业务文件",
            )?;
            self.run(
                &[
                    "update-index",
                    "--add",
                    "--cacheinfo",
                    &format!("100644,{blob},{TREE}/{path}"),
                ],
                "无法登记业务文件",
            )?;
        }
        let tree = self.run(&["write-tree"], "无法创建快照目录")?;
        let mut args = vec!["commit-tree", &tree, "-m", "EngDesign 数据快照"];
        if let Some(base) = base {
            args.extend(["-p", base]);
        }
        let commit = self.run(&args, "无法创建快照提交")?;
        self.run(
            &[
                "push",
                "--quiet",
                self.remote,
                &format!("{commit}:{BRANCH}"),
            ],
            "无法同步快照，仓库可能已更新或令牌缺少写入权限",
        )?;
        Ok(format!(
            "tree:{}",
            self.run(
                &["rev-parse", &format!("{tree}:{TREE}")],
                "无法读取目录版本"
            )?
        ))
    }

    fn restore_tree(&self, oid: &str, output: &Path) -> Result<()> {
        let manifest = self.directory.join("manifest");
        self.download(&format!("{oid}:{}", package::LIST), &manifest)?;
        let files: package::Files =
            serde_json::from_slice(&fs::read(manifest).map_err(error)?).map_err(error)?;
        if !files.contains_key(package::DB) {
            return Err("快照缺少数据库".into());
        }
        let objects = self.directory.join("objects");
        fs::create_dir(&objects).map_err(error)?;
        for (name, hash) in files {
            if name.split('/').any(|s| matches!(s, "" | "." | "..")) || name.contains([':', '\\']) {
                return Err("快照路径无效".into());
            }
            let tmp = self.directory.join("resource");
            self.download(&format!("{oid}:{name}"), &tmp)?;
            if library::digest(&fs::read(&tmp).map_err(error)?) != hash {
                return Err(format!("快照校验失败：{name}"));
            }
            if name == package::DB {
                fs::rename(tmp, output).map_err(error)?;
            } else if !objects.join(&hash).exists() {
                fs::rename(tmp, objects.join(hash)).map_err(error)?;
            }
        }
        package::unpack(output, &objects)
    }

    fn download(&self, target: &str, output: &Path) -> Result<()> {
        let raw_size = self.run(&["cat-file", "-s", target], "远端分支缺少 EngDesign 快照")?;
        let size = raw_size.parse::<u64>().map_err(error)?;
        if size > SYNC_LIMIT {
            return Err("远端快照过大或为空".into());
        }
        let mut child = self
            .command(&["cat-file", "blob", target])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(error)?;
        let mut file = fs::File::create(output).map_err(error)?;
        let result = io::copy(
            &mut child
                .stdout
                .take()
                .ok_or("无法读取远端快照")?
                .take(SYNC_LIMIT + 1),
            &mut file,
        );
        let status = child.wait().map_err(error)?;
        if !status.success() || result.map_err(error)? != size {
            return Err("远端快照下载不完整".into());
        }
        file.flush().map_err(error)
    }
}

/// Local configuration file holding Git access tokens, stored beside the
/// database in the data directory. It is never part of the SQLite snapshot,
/// so tokens are not uploaded by synchronization.
pub const TOKEN_FILE: &str = "git-credentials.json";

fn validate_remote(remote: &str) -> Result<Url> {
    let url = Url::parse(remote).map_err(|_| "请输入 HTTPS Git 仓库地址")?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("请使用不含登录信息的 HTTPS 仓库地址".into());
    }
    Ok(url)
}

fn token_file(store: &Store) -> Result<std::path::PathBuf> {
    Ok(store.config_dir.join(TOKEN_FILE))
}

/// Reads `{ "tokens": { "<remote>": "<token>" } }`. A missing file is empty.
fn read_tokens(path: &Path) -> Result<serde_json::Map<String, serde_json::Value>> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_file() => {}
        Ok(_) => return Err("Git 令牌配置文件不是普通文件，已停止读取".into()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Default::default()),
        Err(e) => return Err(error(e)),
    }
    let text = fs::read_to_string(path).map_err(|_| "无法读取本地 Git 令牌配置文件")?;
    let value: serde_json::Value =
        serde_json::from_str(&text).map_err(|_| "本地 Git 令牌配置文件已损坏，请重新保存配置")?;
    Ok(value
        .get("tokens")
        .and_then(|tokens| tokens.as_object())
        .cloned()
        .unwrap_or_default())
}

pub(crate) fn save_token(path: &Path, remote: &str, token: &str) -> Result<()> {
    // A corrupt file is replaced rather than blocking the user from re-saving.
    let mut tokens = read_tokens(path).unwrap_or_default();
    // Only the current repository is kept, so replaced repositories do not
    // leave stale tokens behind.
    tokens.clear();
    tokens.insert(
        remote.to_owned(),
        serde_json::Value::String(token.to_owned()),
    );
    let body = serde_json::to_vec_pretty(&serde_json::json!({ "version": 1, "tokens": tokens }))
        .map_err(error)?;
    let parent = path.parent().ok_or("数据目录无效")?;
    fs::create_dir_all(parent).map_err(error)?;
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(error)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        temp.as_file()
            .set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(error)?;
    }
    temp.write_all(&body).map_err(error)?;
    temp.as_file().sync_all().map_err(error)?;
    temp.persist(path)
        .map_err(|_| "无法写入本地 Git 令牌配置文件，请检查数据目录的写入权限")?;
    Ok(())
}

pub(crate) fn read_token(path: &Path, remote: &str) -> Result<String> {
    read_tokens(path)?
        .get(remote)
        .and_then(|value| value.as_str())
        .map(str::trim)
        .filter(|token| !token.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| "未找到该仓库的 Git 访问令牌，请在数据管理中重新填写并保存配置".into())
}

// Only the active repository can be previewed. Never include credentials in settings snapshots.
pub fn token_preview(store: &Store, remote: &str, reveal: bool) -> Result<Option<String>> {
    token_preview_for(store, "gitRemote", TOKEN_FILE, remote, reveal)
}

pub(crate) fn token_preview_for(
    store: &Store,
    preference: &str,
    file: &str,
    remote: &str,
    reveal: bool,
) -> Result<Option<String>> {
    let current = store.preference(preference)?;
    if current.as_ref().and_then(|value| value.as_str()) != Some(remote) {
        return Ok(None);
    }
    let tokens = read_tokens(&store.config_dir.join(file))?;
    Ok(tokens
        .get(remote)
        .and_then(|value| value.as_str())
        .map(str::trim)
        .filter(|token| !token.is_empty())
        .map(|token| if reveal { token } else { "********" }.to_owned()))
}

pub fn configure(store: &mut Store, remote: &str, token: &str) -> Result<()> {
    let url = validate_remote(remote)?;
    let token = token.trim();
    if token.is_empty() {
        return Err("请输入 Git 访问令牌".into());
    }
    if token.chars().any(char::is_control) {
        return Err("Git 访问令牌包含无效字符".into());
    }
    save_token(&token_file(store)?, url.as_str(), token)?;
    store.set_preference("gitRemote", serde_json::json!(url.as_str()))
}

pub fn prepare(store: &Store, restore: bool) -> Result<Transfer> {
    let remote = store
        .preference("gitRemote")?
        .and_then(|value| value.as_str().map(str::to_owned))
        .ok_or("请在数据管理中配置 Git 仓库")?;
    let url = validate_remote(&remote)?;
    let token = read_token(&token_file(store)?, url.as_str())?;
    let username = if url.host_str() == Some("github.com") {
        "x-access-token"
    } else {
        "oauth2"
    };
    let auth = (!token.trim().is_empty()).then(|| {
        format!(
            "Authorization: Basic {}",
            STANDARD.encode(format!("{username}:{}", token.trim()))
        )
    });
    stage(store, url.as_str(), auth, "https", restore)
}

pub struct Transfer {
    staging: tempfile::TempDir,
    remote: String,
    auth: Option<String>,
    protocol: &'static str,
    baseline: Option<String>,
    restore: bool,
    changes: u64,
    path: std::path::PathBuf,
}

fn stage(
    store: &Store,
    remote: &str,
    auth: Option<String>,
    protocol: &'static str,
    restore: bool,
) -> Result<Transfer> {
    #[cfg(target_os = "windows")]
    let staging = tempfile::Builder::new()
        .prefix(".almanac-sync-")
        .tempdir_in(store.path.parent().ok_or("数据目录无效")?)
        .map_err(error)?;
    #[cfg(not(target_os = "windows"))]
    let staging = tempfile::tempdir().map_err(error)?;
    let baseline = store
        .preference(&format!("gitMainSnapshot:{remote}"))?
        .and_then(|value| value.as_str().map(str::to_owned));
    if !restore {
        let data = staging.path().join("stage").join(package::DB);
        fs::create_dir_all(data.parent().unwrap()).map_err(error)?;
        store.db.backup(MAIN_DB, &data, None).map_err(error)?;
    }
    Ok(Transfer {
        staging,
        remote: remote.to_owned(),
        auth,
        protocol,
        baseline,
        restore,
        changes: store.db.total_changes(),
        path: store.path.clone(),
    })
}

impl Transfer {
    pub fn execute(&mut self) -> Result<String> {
        let repository = Repository {
            directory: self.staging.path(),
            remote: &self.remote,
            auth: self.auth.take(),
            protocol: self.protocol,
        };
        let remote_head = repository.fetch()?;
        let remote_blob = remote_head
            .as_deref()
            .map(|head| repository.snapshot_blob(head))
            .transpose()?
            .flatten();
        if self.restore {
            let blob = remote_blob
                .ok_or("main 分支还没有 EngDesign 快照，Space 的旧快照不会被当作 EngDesign 恢复")?;
            let path = self.staging.path().join(SNAPSHOT);
            if let Some(oid) = blob.strip_prefix("tree:") {
                repository.restore_tree(oid, &path)?;
            } else {
                repository.download(&blob, &path)?;
            }
            let check = rusqlite::Connection::open_with_flags(
                &path,
                rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
            )
            .map_err(error)?;
            let valid:bool=check.query_row("SELECT (SELECT application_id FROM pragma_application_id)=1095519553 AND (SELECT user_version FROM pragma_user_version)=1",[],|r|r.get(0)).map_err(error)?;
            if !valid {
                return Err("远端快照格式不正确，已取消恢复".into());
            }
            drop(check);
            let incoming = Store::open(path)?;
            library::verify(&incoming.db)?;
            return Ok(blob);
        }
        if remote_blob != self.baseline {
            return Err(
                "远端已有新快照或快照已被移除，请先核对 main 分支。恢复前会自动保留本机快照。"
                    .into(),
            );
        }
        repository.upload(remote_head.as_deref())
    }

    pub fn finish(self, store: &mut Store, next: String) -> Result<()> {
        if self.path != store.path {
            return Err("数据目录已变化，请重新核对同步状态".into());
        }
        if self.restore {
            if self.changes != store.db.total_changes() {
                return Err("下载期间本地数据已修改，已取消恢复，请核对后重试".into());
            }
            restore_snapshot(store, &self.staging.path().join(SNAPSHOT))?;
            store.set_preference("gitRemote", serde_json::json!(self.remote))?;
        }
        store.set_preference(
            &format!("gitMainSnapshot:{}", self.remote),
            serde_json::json!(next),
        )
    }
}

#[cfg(test)]
fn sync(
    store: &mut Store,
    remote: &str,
    auth: Option<String>,
    protocol: &'static str,
    restore: bool,
) -> Result<()> {
    let mut job = stage(store, remote, auth, protocol, restore)?;
    let next = job.execute()?;
    job.finish(store, next)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_remote_allows_first_upload_and_restore_rejects_concurrent_changes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("empty.git");
        assert!(Command::new("git")
            .args(["init", "--bare", "--quiet"])
            .arg(&path)
            .status()
            .unwrap()
            .success());
        let remote = Url::from_file_path(path).unwrap();
        let mut store = Store::open(dir.path().join("db/data.sqlite")).unwrap();
        let mut job = stage(&store, remote.as_str(), None, "file", false).unwrap();
        let transfer = std::thread::spawn(move || {
            let next = job.execute().unwrap();
            (job, next)
        });
        store.snapshot_scope("tasks").unwrap();
        store
            .set_preference("note", serde_json::json!("本地修改"))
            .unwrap();
        let (job, next) = transfer.join().unwrap();
        job.finish(&mut store, next).unwrap();
        let mut restore = stage(&store, remote.as_str(), None, "file", true).unwrap();
        let blob = restore.execute().unwrap();
        store
            .set_preference("note", serde_json::json!("禁止覆盖"))
            .unwrap();
        assert!(restore
            .finish(&mut store, blob)
            .unwrap_err()
            .contains("已取消恢复"));
        assert_eq!(store.preference("note").unwrap().unwrap(), "禁止覆盖");
    }

    #[test]
    fn token_file_round_trip_is_local_and_not_in_snapshot() {
        let temp = tempfile::tempdir().unwrap();
        let mut store = Store::open(temp.path().join("almanac.sqlite")).unwrap();
        assert!(configure(&mut store, "https://example.test/Ab.git", "  ").is_err());
        configure(&mut store, "https://example.test/Ab.git", " secret-1 ").unwrap();
        let remote = "https://example.test/Ab.git";
        assert_eq!(
            token_preview(&store, remote, false).unwrap().as_deref(),
            Some("********")
        );
        assert_eq!(
            token_preview(&store, remote, true).unwrap().as_deref(),
            Some("secret-1")
        );
        assert!(token_preview(&store, "https://example.test/ab.git", true)
            .unwrap()
            .is_none());
        let path = temp.path().join(TOKEN_FILE);
        assert!(path.is_file());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        assert_eq!(
            read_token(&path, "https://example.test/Ab.git").unwrap(),
            "secret-1"
        );
        // Repository paths are case-sensitive.
        assert!(read_token(&path, "https://example.test/ab.git").is_err());
        // Re-configuring replaces the old repository's token.
        configure(&mut store, "https://example.test/other.git", "secret-2").unwrap();
        assert!(read_token(&path, "https://example.test/Ab.git").is_err());
        assert_eq!(
            read_token(&path, "https://example.test/other.git").unwrap(),
            "secret-2"
        );
        // The token never enters the database that synchronization uploads.
        let leaked: i64 = store
            .db
            .query_row(
                "SELECT count(*) FROM preferences WHERE value LIKE '%secret-%'",
                [],
                |row| row.get(0),
            )
            .unwrap_or(0);
        assert_eq!(leaked, 0);
        // A corrupt file reports an error but can be overwritten by saving again.
        fs::write(&path, b"{not json").unwrap();
        assert!(read_token(&path, "https://example.test/other.git").is_err());
        configure(&mut store, "https://example.test/other.git", "secret-3").unwrap();
        assert_eq!(
            read_token(&path, "https://example.test/other.git").unwrap(),
            "secret-3"
        );
    }

    #[test]
    fn validates_https_repo_without_embedded_credentials() {
        assert!(validate_remote("https://github.com/example/private-repo.git").is_ok());
        for url in [
            "file:///tmp/repo",
            "https://name:secret@example.org/repo",
            "https://example.org/repo?token=secret",
            "https://example.org/repo#fragment",
        ] {
            assert!(validate_remote(url).is_err());
        }
    }

    #[test]
    fn legacy_snapshot_upgrades_and_corrupt_new_asset_cannot_replace_local_data() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("old.git");
        assert!(Command::new("git")
            .args(["init", "--quiet", "--bare"])
            .arg(&path)
            .status()
            .unwrap()
            .success());
        let url = Url::from_file_path(path).unwrap();
        let working = dir.path().join("work");
        fs::create_dir_all(working.join("almanac")).unwrap();
        let old = Store::open(working.join(REMOTE_SNAPSHOT)).unwrap();
        old.db
            .execute_batch(
                "INSERT INTO documents(id,name,markdown) VALUES('id','说明.md','before')",
            )
            .unwrap();
        drop(old);
        let repo = Repository {
            directory: &working,
            remote: url.as_str(),
            auth: None,
            protocol: "file",
        };
        repo.run(&["init", "--quiet", "-b", "main"], "init")
            .unwrap();
        repo.run(&["add", REMOTE_SNAPSHOT], "add").unwrap();
        repo.run(&["commit", "-qm", "legacy"], "commit").unwrap();
        repo.run(&["push", "--quiet", url.as_str(), BRANCH], "seed")
            .unwrap();
        let mut local = Store::open(dir.path().join("local/db/data.sqlite")).unwrap();
        sync(&mut local, url.as_str(), None, "file", true).unwrap();
        assert_eq!(
            local
                .db
                .query_row("SELECT markdown FROM documents", [], |r| r
                    .get::<_, String>(0))
                .unwrap(),
            "before"
        );
        sync(&mut local, url.as_str(), None, "file", false).unwrap();
        let head = repo.fetch().unwrap().unwrap();
        repo.run(&["read-tree", &head], "index").unwrap();
        fs::write(working.join("replacement"), "changed").unwrap();
        let blob = repo
            .run(&["hash-object", "-w", "replacement"], "blob")
            .unwrap();
        repo.run(
            &[
                "update-index",
                "--add",
                "--cacheinfo",
                &format!("100644,{blob},{TREE}/文档/PRD/未分组/说明.md"),
            ],
            "change",
        )
        .unwrap();
        let tree = repo.run(&["write-tree"], "tree").unwrap();
        let commit = repo
            .run(
                &["commit-tree", &tree, "-p", &head, "-m", "change"],
                "commit",
            )
            .unwrap();
        repo.run(
            &[
                "push",
                "--quiet",
                url.as_str(),
                &format!("{commit}:{BRANCH}"),
            ],
            "push",
        )
        .unwrap();
        local
            .set_preference("local", serde_json::json!("keep"))
            .unwrap();
        assert!(sync(&mut local, url.as_str(), None, "file", true)
            .unwrap_err()
            .contains("校验失败"));
        assert_eq!(local.preference("local").unwrap().unwrap(), "keep");
    }

    #[test]
    fn git_sync_round_trip_and_conflict() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let remote = root.join("remote.git");
        assert!(Command::new("git")
            .args(["init", "--quiet", "--bare"])
            .arg(&remote)
            .status()
            .unwrap()
            .success());
        let uri = Url::from_file_path(&remote).unwrap();
        let fixture = root.join("fixture");
        fs::create_dir(&fixture).unwrap();
        let old = Repository {
            directory: &fixture,
            remote: uri.as_str(),
            auth: None,
            protocol: "file",
        };
        old.run(&["init", "--quiet"], "init").unwrap();
        fs::write(fixture.join("space-backup.dat"), b"existing Space content").unwrap();
        old.run(&["add", "space-backup.dat"], "add fixture")
            .unwrap();
        let tree = old.run(&["write-tree"], "fixture tree").unwrap();
        let first = old
            .run(
                &["commit-tree", &tree, "-m", "Space fixture"],
                "fixture commit",
            )
            .unwrap();
        old.run(
            &[
                "push",
                "--quiet",
                uri.as_str(),
                &format!("{first}:{BRANCH}"),
            ],
            "seed main",
        )
        .unwrap();
        let mut primary = Store::open(root.join("primary/data.sqlite")).unwrap();
        let mut secondary = Store::open(root.join("secondary/data.sqlite")).unwrap();
        primary
            .set_preference("note", serde_json::json!("待同步便签"))
            .unwrap();
        primary
            .db
            .execute(
                "INSERT INTO files (id, owner, name, original, data) VALUES (?1, ?2, ?3, 0, ?4)",
                rusqlite::params![
                    "attachment-test",
                    "todo",
                    "sample.txt",
                    b"attachment content"
                ],
            )
            .unwrap();
        assert!(sync(&mut secondary, uri.as_str(), None, "file", true)
            .unwrap_err()
            .contains("还没有 EngDesign 快照"));
        primary.db.execute_batch(r#"INSERT INTO prototypes(id,name,entry) VALUES('site','页面','index.html');
        INSERT INTO prototype_files VALUES('site','index.html',CAST('<link href="assets/style.css">' AS BLOB)),('site','assets/style.css',x'6162');
        INSERT INTO documents(id,name,markdown) VALUES('doc','评审.md','![图](almanac-images-doc/p.png)');
        INSERT INTO document_assets VALUES('doc','p.png',x'616263');
        INSERT INTO meeting_notes VALUES('doc');"#).unwrap();
        sync(&mut primary, uri.as_str(), None, "file", false).unwrap();
        let head = old.fetch().unwrap().unwrap();
        assert_eq!(
            old.run(
                &["show", &format!("{head}:space-backup.dat")],
                "Space fixture retained"
            )
            .unwrap(),
            "existing Space content"
        );
        assert!(old
            .run(
                &[
                    "ls-remote",
                    "--heads",
                    uri.as_str(),
                    "refs/heads/almanac-data"
                ],
                "check branch"
            )
            .unwrap()
            .is_empty());
        assert!(sync(&mut secondary, uri.as_str(), None, "file", false)
            .unwrap_err()
            .contains("远端已有新快照"));
        sync(&mut secondary, uri.as_str(), None, "file", true).unwrap();
        assert_eq!(secondary.preference("note").unwrap().unwrap(), "待同步便签");
        let attachment: Vec<u8> = secondary
            .db
            .query_row(
                "SELECT data FROM files WHERE id = 'attachment-test'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(attachment, b"attachment content");
        assert_eq!(secondary.db.query_row("SELECT data FROM prototype_files WHERE prototype='site' AND path='assets/style.css'",[],|r|r.get::<_,Vec<u8>>(0)).unwrap(),b"ab");
        assert_eq!(
            secondary
                .db
                .query_row(
                    "SELECT data FROM document_assets WHERE document='doc'",
                    [],
                    |r| r.get::<_, Vec<u8>>(0)
                )
                .unwrap(),
            b"abc"
        );
        let md = old
            .run(
                &["show", &format!("{head}:{TREE}/文档/会议纪要/评审.md")],
                "read meeting",
            )
            .unwrap();
        assert!(md.contains("图片001.png") && !md.contains("almanac-images"));
        assert!(root.join("secondary/before-restore.sqlite").is_file());
        secondary
            .set_preference("note", serde_json::json!("更新的便签"))
            .unwrap();
        sync(&mut secondary, uri.as_str(), None, "file", false).unwrap();
        assert!(sync(&mut primary, uri.as_str(), None, "file", false)
            .unwrap_err()
            .contains("远端已有新快照"));
    }
}
