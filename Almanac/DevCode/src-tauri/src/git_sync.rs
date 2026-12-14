use crate::store::{error, restore_snapshot, Result, Store};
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
const SNAPSHOT: &str = "almanac.sqlite";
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
        let output = self
            .command(args)
            .output()
            .map_err(|e| format!("{failure} · {}", error(e)))?;
        if !output.status.success() {
            return Err(failure.into());
        }
        Ok(String::from_utf8_lossy(&output.stdout).trim().into())
    }

    fn fetch(&self) -> Result<Option<String>> {
        self.run(&["init", "--quiet"], "无法初始化本地 Git 工作区")?;
        let listed = self.run(
            &["ls-remote", "--refs", self.remote, BRANCH],
            "无法读取仓库，请检查仓库地址、网络和访问令牌",
        )?;
        if listed.is_empty() {
            return Ok(None);
        }
        self.run(
            &[
                "fetch",
                "--quiet",
                "--no-tags",
                "--depth=1",
                self.remote,
                BRANCH,
            ],
            "无法读取远端 main 分支",
        )?;
        self.run(&["rev-parse", "FETCH_HEAD"], "远端版本无效")
            .map(Some)
    }

    fn snapshot_blob(&self, head: &str) -> Result<Option<String>> {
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
        let blob = self.run(&["hash-object", "-w", SNAPSHOT], "无法写入快照对象")?;
        self.run(
            &[
                "update-index",
                "--add",
                "--cacheinfo",
                &format!("100644,{blob},{REMOTE_SNAPSHOT}"),
            ],
            "无法登记快照文件",
        )?;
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
        Ok(blob)
    }

    fn download(&self, target: &str, output: &Path) -> Result<()> {
        let raw_size = self.run(&["cat-file", "-s", target], "远端分支缺少 EngDesign 快照")?;
        let size = raw_size.parse::<u64>().map_err(error)?;
        if size == 0 || size > SYNC_LIMIT {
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

fn save_token(path: &Path, remote: &str, token: &str) -> Result<()> {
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

fn read_token(path: &Path, remote: &str) -> Result<String> {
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
    let current = store.preference("gitRemote")?;
    if current.as_ref().and_then(|value| value.as_str()) != Some(remote) {
        return Ok(None);
    }
    let tokens = read_tokens(&token_file(store)?)?;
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

pub fn synchronize(store: &mut Store, restore: bool) -> Result<()> {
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
    sync(store, url.as_str(), auth, "https", restore)
}

fn sync(
    store: &mut Store,
    remote: &str,
    auth: Option<String>,
    protocol: &str,
    restore: bool,
) -> Result<()> {
    #[cfg(target_os = "windows")]
    let staging = tempfile::Builder::new()
        .prefix(".almanac-sync-")
        .tempdir_in(store.path.parent().ok_or("数据目录无效")?)
        .map_err(error)?;
    #[cfg(not(target_os = "windows"))]
    let staging = tempfile::tempdir().map_err(error)?;
    let repository = Repository {
        directory: staging.path(),
        remote,
        auth,
        protocol,
    };
    let data = staging.path().join(SNAPSHOT);
    let remote_head = repository.fetch()?;
    let remote_blob = remote_head
        .as_deref()
        .map(|head| repository.snapshot_blob(head))
        .transpose()?
        .flatten();
    let baseline_key = format!("gitMainSnapshot:{remote}");
    let next = if restore {
        let blob = remote_blob
            .ok_or("main 分支还没有 EngDesign 快照，Space 的旧快照不会被当作 EngDesign 恢复")?;
        repository.download(&blob, &data)?;
        restore_snapshot(store, &data)?;
        blob
    } else {
        let local_baseline = store
            .preference(&baseline_key)?
            .and_then(|value| value.as_str().map(str::to_string));
        if remote_blob != local_baseline {
            return Err(
                "远端已有新快照或快照已被移除，请先核对 main 分支。恢复前会自动保留本机快照。"
                    .into(),
            );
        }
        store.db.backup(MAIN_DB, &data, None).map_err(error)?;
        if data.metadata().map_err(error)?.len() > SYNC_LIMIT {
            return Err("快照含附件后超过 95 MB，无法通过当前 Git 同步".into());
        }
        repository.upload(remote_head.as_deref())?
    };
    store.set_preference(&baseline_key, serde_json::json!(next))?;
    store.set_preference("gitRemote", serde_json::json!(remote))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_file_round_trip_is_local_and_not_in_snapshot() {
        let temp = tempfile::tempdir().unwrap();
        let mut store = Store::open(temp.path().join("almanac.sqlite")).unwrap();
        assert!(configure(&mut store, "https://example.test/Ab.git", "  ").is_err());
        configure(&mut store, "https://example.test/Ab.git", " secret-1 ").unwrap();
        let remote = "https://example.test/Ab.git";
        assert_eq!(token_preview(&store, remote, false).unwrap().as_deref(), Some("********"));
        assert_eq!(token_preview(&store, remote, true).unwrap().as_deref(), Some("secret-1"));
        assert!(token_preview(&store, "https://example.test/ab.git", true).unwrap().is_none());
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
