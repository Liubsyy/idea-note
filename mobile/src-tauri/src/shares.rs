// 分享记录：哪篇笔记对应哪个分享链接。格式和电脑版 share_associations.rs 相同。
//
// 关联了远程仓库的笔记本，记在它自己的 .ideanote/shares.json 里，跟着 Git 同步，电脑上也能接着更新
// 同一个链接。没有关联的先记在这台手机上，关联以后再搬进去。发布密钥只存在系统钥匙串里。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::{json, Map, Value};
use tauri::{AppHandle, Manager};

use crate::git::{blocking, Result};
use crate::tokens;

const MANIFEST: &str = ".ideanote/shares.json";
/// 电脑版早期版本用的位置。
const LEGACY_MANIFEST: &str = ".idea-note/shares.json";
const KEY: &str = "share-service";
pub const MAX_RESOURCE_BYTES: u64 = 100 * 1024 * 1024;

static LOCK: Mutex<()> = Mutex::new(());

/// 写到一半被系统结束，也不会留下半个文件。
pub fn write_json(path: &Path, value: &Value) -> Result<()> {
    use std::io::Write;
    let run = || -> std::io::Result<()> {
        let dir = path.parent().unwrap_or(Path::new("."));
        fs::create_dir_all(dir)?;
        let mut temp = tempfile::Builder::new().prefix(".ideanote-save-").tempfile_in(dir)?;
        writeln!(temp, "{}", serde_json::to_string_pretty(value)?)?;
        temp.as_file().sync_all()?;
        temp.persist(path).map_err(|e| e.error)?;
        Ok(())
    };
    run().map_err(|e| format!("保存失败：{e}"))
}

/* ------------------------------ 这台手机上的记录 ----------------------------- */

/// { url, books: { 笔记本: { 相对路径: 分享 } } }
struct Local {
    path: PathBuf,
    value: Value,
}

impl Local {
    fn open(app: &AppHandle) -> Result<Self> {
        Self::at(app.path().app_data_dir().map_err(|e| e.to_string())?.join("sharing.json"))
    }

    fn at(path: PathBuf) -> Result<Self> {
        let value = match fs::read_to_string(&path) {
            Ok(text) => serde_json::from_str(&text).unwrap_or_else(|_| json!({})),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => json!({}),
            Err(e) => return Err(format!("读不了分享设置：{e}")),
        };
        Ok(Local { path, value: if value.is_object() { value } else { json!({}) } })
    }

    fn save(&self) -> Result<()> {
        write_json(&self.path, &self.value)
    }

    fn books(&mut self) -> &mut Map<String, Value> {
        let books = self.value.as_object_mut().unwrap().entry("books").or_insert_with(|| json!({}));
        if !books.is_object() {
            *books = json!({});
        }
        books.as_object_mut().unwrap()
    }
}

/* ------------------------------ 仓库里的记录 ------------------------------ */

/// 同一个仓库的 HTTPS 和 SSH 地址算同一个；去掉用户名和令牌，保留大小写和特殊端口。
fn normalize_remote(remote: &str) -> Option<String> {
    let remote = remote.trim();
    let url = if remote.contains("://") {
        tauri::Url::parse(remote).ok()?
    } else {
        let (host, path) = remote.split_once(':')?;
        if host.contains(['/', '\\']) || path.starts_with('\\') || (host.len() == 1 && path.starts_with('/')) {
            return None;
        }
        tauri::Url::parse(&format!("ssh://{host}/{path}")).ok()?
    };
    if !matches!(url.scheme(), "https" | "http" | "ssh" | "git") {
        return None;
    }
    let host = url.host_str()?.to_lowercase();
    let port = url.port().filter(|p| !matches!((url.scheme(), *p), ("ssh", 22) | ("git", 9418)));
    let path = url.path().trim_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    if path.is_empty() {
        return None;
    }
    Some(format!("{host}{}/{path}", port.map(|p| format!(":{p}")).unwrap_or_default()))
}

fn valid_relative(path: &str) -> bool {
    path == "." || (!path.is_empty() && !path.contains(['\\', ':']) && path.split('/').all(|s| !matches!(s, "" | "." | "..")))
}

fn binding_value(value: &Value) -> Option<Value> {
    let (id, service) = (value["id"].as_str()?, value["service"].as_str()?);
    let kind = value.get("kind").and_then(Value::as_str).unwrap_or("note");
    matches!(kind, "note" | "folder").then(|| json!({ "id": id, "service": service, "kind": kind }))
}

fn manifest_path(book: &Path, name: &str) -> Result<PathBuf> {
    let path = book.join(name);
    for entry in [path.parent().unwrap(), path.as_path()] {
        if fs::symlink_metadata(entry).is_ok_and(|m| m.file_type().is_symlink()) {
            return Err("分享记录是一个符号链接，没有改动它".into());
        }
    }
    Ok(path)
}

fn read_manifest_at(path: &Path) -> Result<Option<Value>> {
    const BROKEN: &str = "笔记本里的分享记录（.ideanote/shares.json）读不懂，可能是合并时弄坏了";
    let value: Value = match fs::read_to_string(path) {
        Ok(text) => serde_json::from_str(&text).map_err(|_| BROKEN)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("读不了分享记录：{e}")),
    };
    let repositories = value["repositories"].as_object().filter(|_| value["version"] == 1).ok_or(BROKEN)?;
    for bindings in repositories.values() {
        for (path, binding) in bindings.as_object().ok_or(BROKEN)? {
            if !valid_relative(path) || binding_value(binding).is_none() {
                return Err(BROKEN.into());
            }
        }
    }
    Ok(Some(value))
}

fn read_manifest(book: &Path) -> Result<Value> {
    let path = manifest_path(book, MANIFEST)?;
    let mut manifest = read_manifest_at(&path)?.unwrap_or_else(|| json!({ "version": 1, "repositories": {} }));
    let legacy_path = manifest_path(book, LEGACY_MANIFEST)?;
    if let Some(legacy) = read_manifest_at(&legacy_path)? {
        for (remote, old) in legacy["repositories"].as_object().unwrap() {
            let current = bindings(&mut manifest, remote);
            for (path, binding) in old.as_object().unwrap() {
                current.entry(path.clone()).or_insert_with(|| binding.clone());
            }
        }
        write_json(&path, &manifest)?;
        fs::remove_file(&legacy_path).map_err(|e| e.to_string())?;
        let _ = fs::remove_dir(legacy_path.parent().unwrap());
    }
    Ok(manifest)
}

fn bindings<'a>(manifest: &'a mut Value, remote: &str) -> &'a mut Map<String, Value> {
    let repositories = manifest["repositories"].as_object_mut().unwrap();
    repositories.entry(remote.to_string()).or_insert_with(|| json!({})).as_object_mut().unwrap()
}

/* ---------------------------------- 读写 --------------------------------- */

fn name_of(book: &Path) -> String {
    book.file_name().unwrap_or_default().to_string_lossy().into_owned()
}

/// 读出这个笔记本的全部记录，交给 `change` 改；改过才写回去。
fn with_bindings<T>(local: &mut Local, book: &Path, change: impl FnOnce(&mut Map<String, Value>) -> T) -> Result<T> {
    let name = name_of(book);
    let on_phone = local.books().get(&name).and_then(Value::as_object).cloned().unwrap_or_default();
    let Some(remote) = crate::git::origin_of(book).as_deref().and_then(normalize_remote) else {
        let mut now = on_phone.clone();
        let result = change(&mut now);
        if now != on_phone {
            local.books().insert(name, Value::Object(now));
            local.save()?;
        }
        return Ok(result);
    };
    // 和同步排队，不在合并到一半时改文件。
    crate::git::locked(book, || {
        let mut manifest = read_manifest(book)?;
        let before = bindings(&mut manifest, &remote).clone();
        let mut now = before.clone();
        for (path, binding) in &on_phone {
            now.entry(path.clone()).or_insert_with(|| binding.clone());
        }
        let result = change(&mut now);
        if now != before {
            *bindings(&mut manifest, &remote) = now;
            write_json(&manifest_path(book, MANIFEST)?, &manifest)?;
        }
        if !on_phone.is_empty() {
            local.books().remove(&name);
            local.save()?;
        }
        Ok(result)
    })
}

fn moved(path: &str, from: &str, to: &str) -> Option<String> {
    if path == from {
        return Some(to.into());
    }
    path.strip_prefix(from)?.strip_prefix('/').map(|rest| format!("{to}/{rest}"))
}

fn remap(all: &mut Map<String, Value>, from: &str, to: &str) {
    let changes: Vec<_> = all.keys().filter_map(|p| moved(p, from, to).map(|new| (p.clone(), new))).collect();
    let taken: Vec<_> = changes.into_iter().filter_map(|(old, new)| all.remove(&old).map(|v| (new, v))).collect();
    all.extend(taken);
}

/// 笔记本里的相对路径，笔记本自己是 "."。
fn relative(book: &Path, path: &str) -> Result<String> {
    let path = Path::new(path).strip_prefix(book).map_err(|_| "它不在当前笔记本里")?.to_string_lossy().into_owned();
    let path = if path.is_empty() { ".".into() } else { path };
    valid_relative(&path).then_some(path).ok_or_else(|| "这个名字不能分享，换一个再试".into())
}

fn guarded<T>(app: &AppHandle, run: impl FnOnce(&mut Local) -> Result<T>) -> Result<T> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    run(&mut Local::open(app)?)
}

/// 服务地址、密钥，以及这个笔记本的全部分享记录（相对路径 → 分享）。
#[tauri::command]
pub async fn share_load(app: AppHandle, book: Option<PathBuf>) -> Result<Value> {
    blocking(move || {
        guarded(&app, |local| {
            let shares = book.map_or(Ok(Map::new()), |book| with_bindings(local, &book, |all| all.clone()))?;
            let url = local.value["url"].as_str().unwrap_or("");
            Ok(json!({ "url": url, "key": tokens::load(KEY)?.unwrap_or_default(), "shares": shares }))
        })
    })
    .await
}

#[tauri::command]
pub async fn share_save(app: AppHandle, url: String, key: String) -> Result<()> {
    blocking(move || {
        guarded(&app, |local| {
            if key.is_empty() { tokens::delete(KEY)? } else { tokens::save(KEY, &key)? }
            local.value["url"] = url.into();
            local.save()
        })
    })
    .await
}

#[tauri::command]
pub async fn share_bind(app: AppHandle, book: PathBuf, path: String, id: String, service: String, kind: String) -> Result<()> {
    if !matches!(kind.as_str(), "note" | "folder") {
        return Err("不认识的分享类型".into());
    }
    blocking(move || {
        let key = relative(&book, &path)?;
        guarded(&app, |local| {
            with_bindings(local, &book, |all| all.insert(key, json!({ "id": id, "service": service, "kind": kind })))?;
            Ok(())
        })
    })
    .await
}

/// 笔记或文件夹改名、移动之后，记录跟着走。
#[tauri::command]
pub async fn share_moved(app: AppHandle, book: PathBuf, from: String, to: String) -> Result<()> {
    blocking(move || {
        let (from, to) = (relative(&book, &from)?, relative(&book, &to)?);
        guarded(&app, |local| with_bindings(local, &book, |all| remap(all, &from, &to)))
    })
    .await
}

pub fn book_renamed(app: &AppHandle, from: &str, to: &str) -> Result<()> {
    guarded(app, |local| {
        if let Some(shares) = local.books().remove(from) {
            local.books().insert(to.into(), shares);
            local.save()?;
        }
        Ok(())
    })
}

pub fn book_removed(app: &AppHandle, name: &str) -> Result<()> {
    guarded(app, |local| if local.books().remove(name).is_some() { local.save() } else { Ok(()) })
}

/* ---------------------------------- 附件 --------------------------------- */

/// 附件的大小和真实位置：笔记本里的 `图.png` 可能是个链接，指向别的地方。
#[tauri::command]
pub fn share_resource_stat(path: String, root: String) -> Result<Value> {
    let real = fs::canonicalize(&path).map_err(|_| "找不到这个附件")?;
    let meta = fs::metadata(&real).map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() > MAX_RESOURCE_BYTES {
        return Err("附件不是文件，或者超过了 100 MB".into());
    }
    let root = fs::canonicalize(&root).map_or(root, |p| p.to_string_lossy().into_owned());
    Ok(json!({ "size": meta.len(), "path": real.to_string_lossy(), "root": root }))
}

/// `path` 是发布前给用户看过的真实位置；之后被换成了链接，就不再上传。
pub fn open_resource(path: &str) -> Result<fs::File> {
    let same = fs::canonicalize(path).is_ok_and(|real| real.to_string_lossy() == path);
    let file = fs::File::open(path).ok().filter(|_| same).ok_or("附件刚刚变了，重新打开分享再试")?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() > MAX_RESOURCE_BYTES {
        return Err("附件不是文件，或者超过了 100 MB".into());
    }
    Ok(file)
}

/* --------------------------------- 文件夹 -------------------------------- */

/// 要公开的文件夹里有什么。隐藏文件和符号链接不公开：里面可能有密钥，或者指向别的地方。
fn scan_folder(path: &str) -> Result<Value> {
    let root = fs::canonicalize(path).map_err(|_| "找不到这个文件夹")?;
    let (mut entries, mut excluded, mut total) = (Vec::new(), Vec::new(), 0);
    walk(&root, "", &mut entries, &mut excluded, &mut total)?;
    Ok(json!({ "entries": entries, "excluded": excluded }))
}

fn walk(dir: &Path, prefix: &str, entries: &mut Vec<Value>, excluded: &mut Vec<String>, total: &mut u64) -> Result<()> {
    let read = |e: std::io::Error| format!("读不了「{}」：{e}", if prefix.is_empty() { "." } else { prefix });
    let mut children = Vec::new();
    for entry in fs::read_dir(dir).map_err(read)? {
        let entry = entry.map_err(read)?;
        let name = entry.file_name().into_string().map_err(|_| "有个文件的名字不是有效的文字，不能分享")?;
        let relative = if prefix.is_empty() { name.clone() } else { format!("{prefix}/{name}") };
        let kind = entry.file_type().map_err(read)?;
        if name.starts_with('.') || !(kind.is_dir() || kind.is_file()) {
            // 应用和系统自己的文件不用提。
            if !matches!(name.as_str(), ".git" | ".ideanote" | ".idea-note" | ".DS_Store") {
                excluded.push(relative);
            }
            continue;
        }
        children.push((kind.is_file(), name.to_lowercase(), relative, entry));
    }
    excluded.sort();
    // 文件夹在前。
    children.sort_by(|a, b| (a.0, &a.1, &a.2).cmp(&(b.0, &b.1, &b.2)));
    for (is_file, lower, relative, entry) in children {
        let real = entry.path();
        if !is_file {
            entries.push(json!({ "kind": "directory", "path": relative, "real": real, "size": 0, "mtime": 0, "text": null }));
            walk(&real, &relative, entries, excluded, total)?;
            continue;
        }
        let meta = entry.metadata().map_err(read)?;
        *total += meta.len();
        if *total > MAX_RESOURCE_BYTES {
            return Err("文件夹超过 100 MB，不能分享".into());
        }
        let text = if lower.ends_with(".md") || lower.ends_with(".markdown") {
            let bytes = fs::read(&real).map_err(read)?;
            Some(crate::encoding::decode(bytes).map_err(|e| format!("{relative}：{e}"))?.0)
        } else {
            None
        };
        let mtime = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
        entries.push(json!({ "kind": "file", "path": relative, "real": real, "size": meta.len(), "mtime": mtime, "text": text }));
    }
    Ok(())
}

#[tauri::command]
pub async fn share_folder_scan(path: String) -> Result<Value> {
    blocking(move || scan_folder(&path)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn share(id: &str) -> Value {
        json!({ "id": id, "service": "https://share.test", "kind": "note" })
    }

    fn put(local: &mut Local, book: &Path, path: &str, id: &str) {
        with_bindings(local, book, |all| all.insert(path.into(), share(id))).unwrap();
    }

    fn get(local: &mut Local, book: &Path) -> Map<String, Value> {
        with_bindings(local, book, |all| all.clone()).unwrap()
    }

    #[test]
    fn remote_identity_ignores_protocol_credentials_and_git_suffix() {
        for url in [
            "git@GitHub.com:Owner/notes.git",
            "ssh://git@github.com:22/Owner/notes.git",
            "https://user:token@github.com/Owner/notes.git/",
            "https://github.com/Owner/notes",
        ] {
            assert_eq!(normalize_remote(url).as_deref(), Some("github.com/Owner/notes"));
        }
        assert_ne!(normalize_remote("ssh://git@host:2222/notes.git"), normalize_remote("ssh://git@host/notes.git"));
        assert_eq!(normalize_remote("file:///notes"), None);
    }

    #[test]
    fn records_wait_on_the_phone_until_the_notebook_has_a_remote() {
        let dir = tempfile::tempdir().unwrap();
        let book = dir.path().join("甲");
        fs::create_dir(&book).unwrap();
        let file = dir.path().join("sharing.json");
        let mut local = Local::at(file.clone()).unwrap();
        put(&mut local, &book, "工作/a.md", "1");
        assert!(!book.join(".ideanote").exists());
        // 重新打开应用后还在。
        let mut local = Local::at(file.clone()).unwrap();
        assert_eq!(get(&mut local, &book)["工作/a.md"]["id"], "1");

        let repo = git2::Repository::init(&book).unwrap();
        repo.remote("origin", "https://me:secret@example.com/me/notes.git").unwrap();
        assert_eq!(get(&mut local, &book)["工作/a.md"]["id"], "1");
        let text = fs::read_to_string(book.join(MANIFEST)).unwrap();
        // 电脑版读的就是这个结构。
        let manifest: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(manifest, json!({ "version": 1, "repositories": { "example.com/me/notes": { "工作/a.md": share("1") } } }));
        assert!(Local::at(file).unwrap().books().is_empty());
        // 换了仓库就不再认，免得更新到别人的链接。
        repo.remote_set_url("origin", "https://example.com/fork/notes.git").unwrap();
        assert!(get(&mut local, &book).is_empty());
    }

    #[test]
    fn records_follow_renames_and_moves() {
        let mut all = Map::from_iter([("工作/a.md".into(), share("1")), ("工作2/b.md".into(), share("2")), ("工作".into(), share("3"))]);
        remap(&mut all, "工作", "归档/工作");
        assert_eq!(all["归档/工作/a.md"]["id"], "1");
        assert_eq!(all["归档/工作"]["id"], "3");
        assert_eq!(all["工作2/b.md"]["id"], "2");
        assert_eq!(all.len(), 3);
    }

    #[test]
    fn a_whole_notebook_is_recorded_like_on_the_desktop() {
        let book = Path::new("/notes/甲");
        assert_eq!(relative(book, "/notes/甲").unwrap(), ".");
        assert_eq!(relative(book, "/notes/甲/工作").unwrap(), "工作");
        assert!(relative(book, "/notes/乙").is_err());
    }

    #[test]
    fn folder_scan_lists_everything_except_hidden_files_and_links() {
        let dir = tempfile::tempdir().unwrap();
        let base = fs::canonicalize(dir.path()).unwrap();
        for d in ["空", "子", ".ideanote", ".git"] {
            fs::create_dir(base.join(d)).unwrap();
        }
        for f in ["子/笔记.md", "a.txt", ".env", ".ideanote/vault.json", ".git/config"] {
            fs::write(base.join(f), "x").unwrap();
        }
        std::os::unix::fs::symlink("/etc", base.join("链接")).unwrap();
        let scan = || scan_folder(base.to_str().unwrap()).unwrap();
        let before = scan();
        let paths: Vec<_> = before["entries"].as_array().unwrap().iter().map(|e| e["path"].as_str().unwrap()).collect();
        assert_eq!(paths, ["子", "子/笔记.md", "空", "a.txt"]);
        assert_eq!(before["entries"][1]["text"], "x");
        assert_eq!(before["entries"][3]["text"], Value::Null);
        assert_eq!(before["excluded"], json!([".env", "链接"]));
        // 看过清单以后又放进来的，发布前能发现。
        assert_eq!(before, scan());
        fs::write(base.join("子/新的.txt"), "x").unwrap();
        assert_ne!(before, scan());
    }

    #[test]
    fn a_broken_record_is_reported_and_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let book = dir.path().join("甲");
        let repo = git2::Repository::init(&book).unwrap();
        repo.remote("origin", "https://example.com/me/notes.git").unwrap();
        fs::create_dir(book.join(".ideanote")).unwrap();
        fs::write(book.join(MANIFEST), "<<<<<<< 本机").unwrap();
        let mut local = Local::at(dir.path().join("sharing.json")).unwrap();
        assert!(with_bindings(&mut local, &book, |all| all.insert("a.md".into(), share("1"))).is_err());
        assert_eq!(fs::read_to_string(book.join(MANIFEST)).unwrap(), "<<<<<<< 本机");
    }

    #[test]
    fn attachments_resolve_links_and_reject_unreviewed_paths() {
        let dir = tempfile::tempdir().unwrap();
        let base = fs::canonicalize(dir.path()).unwrap();
        fs::write(base.join("别处.txt"), "x").unwrap();
        std::os::unix::fs::symlink(base.join("别处.txt"), base.join("图.png")).unwrap();
        let link = base.join("图.png").to_string_lossy().into_owned();
        let stat = share_resource_stat(link.clone(), base.to_string_lossy().into_owned()).unwrap();
        assert!(stat["path"].as_str().unwrap().ends_with("别处.txt"));
        assert!(open_resource(stat["path"].as_str().unwrap()).is_ok());
        assert!(open_resource(&link).is_err());
    }
}
