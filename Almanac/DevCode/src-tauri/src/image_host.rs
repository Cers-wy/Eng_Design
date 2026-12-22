use crate::{access, error, git_sync, store::Store, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{Client, StatusCode, Url};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::{sync::LazyLock, time::Duration};
use tauri::async_runtime::Mutex;
use uuid::Uuid;

const TOKEN_FILE: &str = "image-host-credentials.json";
const PREFERENCE: &str = "imageHostRemote";
static UPLOAD: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));
static CLIENT: LazyLock<Option<Client>> = LazyLock::new(|| {
    Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(18))
        .connect_timeout(Duration::from_secs(5))
        .pool_idle_timeout(Duration::from_secs(20))
        .pool_max_idle_per_host(1)
        .user_agent("EngDesign")
        .build()
        .ok()
});

fn repository(remote: &str) -> Result<(String, String)> {
    let url = Url::parse(remote.trim()).map_err(error)?;
    let path: Vec<_> = url.path().trim_matches('/').split('/').collect();
    let valid = |segment: &str| {
        !segment.is_empty()
            && segment != "."
            && segment != ".."
            && segment
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    };
    if url.scheme() != "https"
        || url.host_str() != Some("github.com")
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || path.len() != 2
    {
        return Err("请输入 GitHub 图床仓库地址".into());
    }
    let repo = path[1].strip_suffix(".git").unwrap_or(path[1]);
    if !valid(path[0]) || !valid(repo) {
        return Err("GitHub 仓库名称无效".into());
    }
    Ok((path[0].into(), repo.into()))
}

#[tauri::command]
pub async fn configure_image_host(
    app: tauri::AppHandle,
    remote: String,
    token: String,
) -> Result<String> {
    access(app, move |store| configure(store, &remote, &token)).await
}

fn configure(store: &Store, remote: &str, token: &str) -> Result<String> {
    if remote.trim().is_empty() {
        store.set_preference(PREFERENCE, Value::Null)?;
        return Ok(String::new());
    }
    let (owner, repo) = repository(remote)?;
    let canonical = format!("https://github.com/{owner}/{repo}");
    let file = store.config_dir.join(TOKEN_FILE);
    let token = token.trim();
    if token.is_empty() {
        git_sync::read_token(&file, &canonical)?;
    } else {
        if token.chars().any(char::is_control) {
            return Err("GitHub 令牌包含无效字符".into());
        }
        // The local JSON stores the original token without encryption; the
        // credential file is separate from the synchronized business database.
        git_sync::save_token(&file, &canonical, token)?;
    }
    store.set_preference(PREFERENCE, json!(canonical))?;
    Ok(canonical)
}

#[tauri::command]
pub async fn image_host_token_preview(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    remote: String,
    reveal: bool,
) -> Result<Option<String>> {
    if window.label() != "main" {
        return Err("请在主窗口查看配置".into());
    }
    access(app, move |store| {
        git_sync::token_preview_for(store, PREFERENCE, TOKEN_FILE, &remote, reveal)
    })
    .await
}

fn credentials(store: &Store) -> Result<(String, String, String)> {
    let value = store
        .preference(PREFERENCE)?
        .and_then(|v| v.as_str().map(str::to_owned))
        .ok_or("尚未配置 GitHub 图床")?;
    let (owner, repo) = repository(&value)?;
    let token = git_sync::read_token(&store.config_dir.join(TOKEN_FILE), &value)?;
    Ok((owner, repo, token))
}

async fn small_json(mut response: reqwest::Response) -> Result<Value> {
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "图床响应中断")? {
        if body.len() + chunk.len() > 2 * 1024 * 1024 {
            return Err("图床响应超出限制".into());
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|_| "图床响应无法读取".into())
}

fn raw_link(details: &Value, path: &str, expected_size: usize) -> Result<String> {
    if details["path"] != path || details["size"].as_u64() != Some(expected_size as u64) {
        return Err("图床文件与上传请求不一致".into());
    }
    let mut url = Url::parse(
        details["download_url"]
            .as_str()
            .ok_or("图床未返回图片地址")?,
    )
    .map_err(|_| "图床返回了无效图片地址")?;
    if url.scheme() != "https"
        || url.host_str() != Some("raw.githubusercontent.com")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || !url.path().ends_with(&format!("/{path}"))
    {
        return Err("图床返回了无效图片地址".into());
    }
    // A temporary private URL is replaced with GitHub's authenticated raw route.
    if url.query().is_some() {
        let mut parts = url.path().trim_start_matches('/').splitn(3, '/');
        let owner = parts.next().ok_or("图床返回了无效图片地址")?;
        let repo = parts.next().ok_or("图床返回了无效图片地址")?;
        let rest = parts.next().ok_or("图床返回了无效图片地址")?;
        return Ok(format!("https://github.com/{owner}/{repo}/raw/{rest}"));
    }
    url.set_query(None);
    url.set_fragment(None);
    Ok(url.into())
}

async fn publish(
    owner: &str,
    repo: &str,
    token: &str,
    path: &str,
    data: Vec<u8>,
) -> Result<String> {
    let client = CLIENT.as_ref().ok_or("图床连接不可用")?;
    let endpoint = format!("https://api.github.com/repos/{owner}/{repo}/contents/{path}");
    let size = data.len();
    // Encode and release the original before constructing the request body.
    let content = tauri::async_runtime::spawn_blocking(move || STANDARD.encode(data))
        .await
        .map_err(error)?;
    #[derive(serde::Serialize)]
    struct Body<'a> {
        message: &'a str,
        content: String,
    }
    let body = tauri::async_runtime::spawn_blocking(move || {
        serde_json::to_vec(&Body {
            message: "Add EngDesign document image",
            content,
        })
        .map_err(error)
    })
    .await
    .map_err(error)??;
    let response = client
        .put(&endpoint)
        .bearer_auth(token)
        .header("Accept", "application/vnd.github+json")
        .header("Content-Type", "application/json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .body(body)
        .send()
        .await
        .map_err(|_| "图床上传失败或已超时")?;
    let status = response.status();
    if status.is_success() {
        return raw_link(&small_json(response).await?["content"], path, size);
    }
    drop(response);
    if matches!(
        status,
        StatusCode::UNPROCESSABLE_ENTITY | StatusCode::CONFLICT
    ) {
        // A timeout may have happened after the server committed this stable asset path.
        let response = client
            .get(endpoint)
            .timeout(Duration::from_secs(5))
            .bearer_auth(token)
            .header("Accept", "application/vnd.github.object+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .send()
            .await
            .map_err(|_| "图床结果暂不可用")?;
        if response.status().is_success() {
            return raw_link(&small_json(response).await?, path, size);
        }
    }
    Err(match status {
        StatusCode::UNAUTHORIZED => "GitHub Token 无效或已过期",
        StatusCode::FORBIDDEN => "GitHub 拒绝上传，请确认 Token 内容写权限",
        StatusCode::NOT_FOUND => "图床仓库不存在或 Token 无访问权限",
        _ => "图床未能保存图片",
    }
    .into())
}

// A small, generated 24 × 24 PNG, with no user data.
const TEST_PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAANElEQVR4nGPQrr2Dhj58+4+GiFHDMGoQHQ0iTxummlGD6GnQ4EtHowYRNmjwpaNRgwiqAQBi/vZdmiRcVgAAAABJRU5ErkJggg==";

#[tauri::command]
pub async fn test_image_host(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<String> {
    if window.label() != "main" {
        return Err("请在主窗口测试图床".into());
    }
    let _slot = UPLOAD.lock().await;
    let (owner, repo, token) = access(app, |store| credentials(store)).await?;
    let data = STANDARD.decode(TEST_PNG).map_err(error)?;
    let path = format!("engdesign-images/_test/{}.png", Uuid::new_v4());
    let url = publish(&owner, &repo, &token, &path, data.clone()).await?;
    let client = CLIENT.as_ref().ok_or("图床连接不可用")?;
    let response = client
        .get(format!(
            "https://api.github.com/repos/{owner}/{repo}/contents/{path}"
        ))
        .bearer_auth(&token)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .await
        .map_err(|_| "测试图片已上传，但读取验证失败")?;
    if !response.status().is_success() {
        return Err("测试图片已上传，但读取验证失败".into());
    }
    let item = small_json(response).await?;
    let encoded: String = item["content"]
        .as_str()
        .unwrap_or_default()
        .chars()
        .filter(|ch| !ch.is_ascii_whitespace())
        .collect();
    if item["path"] != path || STANDARD.decode(encoded).ok().as_deref() != Some(data.as_slice()) {
        return Err("测试图片已上传，但读取内容不一致".into());
    }
    Ok(url)
}

#[tauri::command]
pub async fn upload_document_image(
    app: tauri::AppHandle,
    id: Uuid,
    name: String,
) -> Result<String> {
    let _slot = UPLOAD.lock().await;
    let id = id.to_string();
    let input = access(app.clone(), {
        let (id, name) = (id.clone(), name.clone());
        move |store| {
            let url: Option<String> = store
                .db
                .query_row(
                    "SELECT url FROM document_image_uploads WHERE document=?1 AND name=?2",
                    params![id, name],
                    |row| row.get(0),
                )
                .map_err(error)?;
            if let Some(url) = url {
                return Ok(Ok(url));
            }
            let credentials = credentials(store)?;
            let data = store
                .db
                .query_row(
                    "SELECT data FROM document_assets WHERE document=?1 AND name=?2",
                    params![id, name],
                    |row| row.get::<_, Vec<u8>>(0),
                )
                .optional()
                .map_err(error)?
                .ok_or("原图已不存在")?;
            Ok(Err((credentials, data)))
        }
    })
    .await?;
    let ((owner, repo, token), data) = match input {
        Ok(url) => return Ok(url),
        Err(input) => input,
    };
    let path = format!("engdesign-images/{id}/{name}");
    let url = publish(&owner, &repo, &token, &path, data).await?;
    access(app, {
        let url = url.clone();
        move |store| {
            store
                .db
                .execute(
                    "UPDATE document_image_uploads SET url=?3 WHERE document=?1 AND name=?2",
                    params![id, name, url],
                )
                .map_err(error)?;
            Ok(())
        }
    })
    .await?;
    Ok(url)
}

#[tauri::command]
pub async fn finalize_document_image(app: tauri::AppHandle, id: Uuid, name: String) -> Result<()> {
    access(app, move |store| {
        finalize(&mut store.db, &id.to_string(), &name)
    })
    .await
}

fn finalize(db: &mut rusqlite::Connection, id: &str, name: &str) -> Result<()> {
    let tx = db.transaction().map_err(error)?;
    let found = tx.query_row(
        "SELECT d.markdown,u.url FROM document_image_uploads u JOIN documents d ON d.id=u.document
         WHERE u.document=?1 AND u.name=?2 AND u.url IS NOT NULL",
        params![id, name], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
    ).optional().map_err(error)?;
    let Some((markdown, remote)) = found else {
        return Ok(());
    };
    let local = regex::escape(&format!("almanac-images-{id}/{name}"));
    let image = regex::Regex::new(&format!(
        r#"(?im)(!\[(?:\\.|[^\]\\\n])*\]\(\s*<?|^ {{0,3}}\[[^\]\n]+\]:\s*<?|<img\b[^>]*?\bsrc=["']){}([>\s)"'])"#, local
    )).map_err(error)?;
    let text = image.replace_all(&markdown, |captures: &regex::Captures<'_>| {
        format!("{}{}{}", &captures[1], remote, &captures[2])
    });
    if text != markdown {
        tx.execute(
            "UPDATE documents SET markdown=?2,updated_at=unixepoch() WHERE id=?1",
            params![id, text.as_ref()],
        )
        .map_err(error)?;
    }
    crate::documents::release_published_assets(&tx, id, text.as_ref())?;
    tx.commit().map_err(error)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn image_host_token_is_plaintext_local_and_only_revealed_on_request() {
        let temp = tempfile::tempdir().unwrap();
        let store = Store::open(temp.path().join("almanac.sqlite")).unwrap();
        let remote = configure(
            &store,
            "https://github.com/team/pictures.git",
            "example-token",
        )
        .unwrap();
        assert_eq!(remote, "https://github.com/team/pictures");
        let preview = |remote, reveal| {
            git_sync::token_preview_for(&store, PREFERENCE, TOKEN_FILE, remote, reveal).unwrap()
        };
        assert_eq!(preview(&remote, false).as_deref(), Some("********"));
        assert_eq!(preview(&remote, true).as_deref(), Some("example-token"));
        assert_eq!(preview("https://github.com/team/other", true), None);
        let file = store.config_dir.join(TOKEN_FILE);
        let json: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(json["tokens"][&remote], "example-token");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&file).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        assert_eq!(credentials(&store).unwrap().2, "example-token");
        assert_eq!(configure(&store, &remote, "").unwrap(), remote);
        let found: i64 = store
            .db
            .query_row(
                "SELECT count(*) FROM preferences WHERE value LIKE '%example-token%'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(found, 0);
    }

    #[test]
    fn background_finalize_rewrites_image_references_and_removes_original() {
        let temp = tempfile::tempdir().unwrap();
        let mut store = Store::open(temp.path().join("数据库/业务数据.sqlite")).unwrap();
        let id = Uuid::new_v4().to_string();
        let name = format!("{}.png", Uuid::new_v4());
        let local = format!("almanac-images-{id}/{name}");
        let markdown = format!("![]({local})\n[photo]: <{local}>\n<img src=\"{local}\">");
        let remote = "https://raw.githubusercontent.com/team/pictures/main/image.png";
        store
            .db
            .execute(
                "INSERT INTO documents(id,name,markdown) VALUES(?1,'test.md',?2)",
                params![id, markdown],
            )
            .unwrap();
        store
            .db
            .execute(
                "INSERT INTO document_assets VALUES(?1,?2,x'010203')",
                params![id, name],
            )
            .unwrap();
        store
            .db
            .execute(
                "INSERT INTO document_image_uploads VALUES(?1,?2,NULL)",
                params![id, name],
            )
            .unwrap();
        finalize(&mut store.db, &id, &name).unwrap();
        assert_eq!(
            store
                .db
                .query_row("SELECT count(*) FROM document_assets", [], |r| r
                    .get::<_, u32>(0))
                .unwrap(),
            1
        );
        store
            .db
            .execute("UPDATE document_image_uploads SET url=?1", [remote])
            .unwrap();
        finalize(&mut store.db, &id, &name).unwrap();
        assert_eq!(
            store
                .db
                .query_row("SELECT count(*) FROM document_assets", [], |r| r
                    .get::<_, u32>(0))
                .unwrap(),
            0
        );
        let saved: String = store
            .db
            .query_row("SELECT markdown FROM documents", [], |r| r.get(0))
            .unwrap();
        assert_eq!(saved, markdown.replace(&local, remote));
        assert_eq!(
            store
                .db
                .query_row("SELECT url FROM document_image_uploads", [], |r| r
                    .get::<_, String>(0))
                .unwrap(),
            remote
        );
        finalize(&mut store.db, &id, &name).unwrap();
        crate::library::verify(&store.db).unwrap();
    }

    #[test]
    fn restricts_target_and_strips_temporary_read_tokens() {
        assert_eq!(
            repository("https://github.com/team/pictures.git").unwrap(),
            ("team".into(), "pictures".into())
        );
        assert!(repository("https://github.com@elsewhere.test/team/pictures").is_err());
        assert!(repository("https://github.com/team/pictures?token=test").is_err());
        let item = json!({"path":"images/p.png","size":4,
            "download_url":"https://raw.githubusercontent.com/team/pictures/main/images/p.png?token=secret"});
        assert_eq!(
            raw_link(&item, "images/p.png", 4).unwrap(),
            "https://github.com/team/pictures/raw/main/images/p.png"
        );
        assert!(raw_link(&item, "images/p.png", 7).is_err());
    }
}
