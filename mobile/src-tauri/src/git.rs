// 笔记本的 Git 同步。电脑版调用系统的 git 程序，手机上没有，这里用 libgit2 重写。
//
// 一次同步由界面分几步调用（见 src/lib/git.ts）：本地提交 → 拉取 → 合并 → 推送。
// 只有合并会改动笔记文件，它不联网、很快完成，界面在这一步前后存盘和重读打开的笔记。
//
// 和电脑版不同的一点：有冲突时电脑版会把带标记的文件直接推上去，手机上留在本地，
// 选完才推送。合并在内存里完成，任何一步中断都不会留下“合并到一半”的仓库。

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use git2::{
    build::CheckoutBuilder, AutotagOption, Commit, Delta, DiffOptions, Direction, ErrorCode, FetchOptions,
    Index, IndexAddOption, IndexEntry, MergeFileOptions, ObjectType, Oid, PushOptions, RemoteCallbacks,
    Repository, RepositoryInitOptions, Signature,
};
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::AppHandle;

use crate::books::{self, Book};
use crate::git_http::{host, with_login, Failure};
use crate::accounts::{self, Platform};
use crate::tokens;

/// 冲突标记两边的名字。界面和“还有没有没选完的冲突”都靠它们识别。
const OURS: &str = "本机";
const THEIRS: &str = "远端";
/// 笔记本 .git/config 里记的登录用户名，令牌在钥匙串里。
const USERNAME: &str = "ideanote.username";
/// 用平台账号登录的笔记本，值是平台的代号，如 github；这时不用上面的用户名。
const ACCOUNT: &str = "ideanote.account";
const LAST_SYNC: &str = "ideanote.lastsync";
/// 正在写进笔记目录的提交。应用在这时被结束，下次据此补完。
const APPLYING: &str = "ideanote-applying";
/// 同步页最多列出这么多项，数量另外统计。
const LIST_LIMIT: usize = 200;
const MAX_NOTE_BYTES: u64 = 8 * 1024 * 1024;

pub type Result<T, E = String> = std::result::Result<T, E>;

fn text(e: git2::Error) -> String {
    format!("同步失败：{}", e.message())
}

/* -------------------------------- 仓库和锁 -------------------------------- */

/// 改动同一个仓库的操作排队进行。联网时不占着，免得查状态也要等。
fn lock_of(dir: &Path) -> Arc<Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = OnceLock::new();
    let mut locks = LOCKS.get_or_init(Mutex::default).lock().unwrap_or_else(|e| e.into_inner());
    locks
        .entry(dir.to_path_buf())
        .or_insert_with(|| {
            // 应用上次在写索引时被系统结束，会留下锁文件，之后的操作全都失败。
            // 手机上只有这个应用会动这个仓库，启动后第一次使用时清掉是安全的。
            for name in ["index.lock", "HEAD.lock", "config.lock"] {
                let _ = fs::remove_file(dir.join(".git").join(name));
            }
            Arc::default()
        })
        .clone()
}

pub fn locked<T>(dir: &Path, run: impl FnOnce() -> T) -> T {
    let lock = lock_of(dir);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    run()
}

fn open(dir: &Path) -> Result<Option<Repository>> {
    match Repository::open(dir) {
        Ok(repo) => Ok(Some(repo)),
        Err(e) if e.code() == ErrorCode::NotFound => Ok(None),
        Err(e) => Err(text(e)),
    }
}

fn opened(dir: &Path) -> Result<Repository> {
    open(dir)?.ok_or_else(|| "这个笔记本还没有关联远程仓库".into())
}

fn remote_url(repo: &Repository) -> Option<String> {
    repo.find_remote("origin").ok()?.url().map(String::from)
}

fn setting(repo: &Repository, key: &str) -> Option<String> {
    repo.config().ok()?.get_string(key).ok()
}

/// 当前分支的完整引用名，还没有提交时也有。
fn branch_ref(repo: &Repository) -> Result<String> {
    let head = repo.find_reference("HEAD").map_err(text)?;
    Ok(head.symbolic_target().unwrap_or("refs/heads/main").to_string())
}

fn short(branch_ref: &str) -> &str {
    branch_ref.strip_prefix("refs/heads/").unwrap_or(branch_ref)
}

fn head_commit(repo: &Repository) -> Option<Commit<'_>> {
    repo.head().ok()?.peel_to_commit().ok()
}

/// 上次拉取时远端的最新提交。
fn upstream_commit(repo: &Repository) -> Option<Commit<'_>> {
    let name = format!("refs/remotes/origin/{}", short(&branch_ref(repo).ok()?));
    repo.find_reference(&name).ok()?.peel_to_commit().ok()
}

fn signature(repo: &Repository) -> Result<Signature<'static>> {
    // 和电脑版没有配置 Git 身份时用的名字相同。
    repo.signature()
        .ok()
        .map(|s| s.to_owned())
        .map_or_else(|| Signature::now("Idea Note", "idea-note@local"), Ok)
        .map_err(text)
}

/* ---------------------------------- 状态 --------------------------------- */

#[derive(Serialize, Debug, PartialEq)]
pub struct Change {
    path: String,
    added: usize,
    removed: usize,
    gone: bool,
    conflict: bool,
}

#[derive(Serialize, Debug, Default)]
pub struct Status {
    remote: Option<String>,
    username: Option<String>,
    /// 用哪个平台的账号同步；没有时是手填的令牌。
    platform: Option<Platform>,
    /// 还没推送的修改，不管有没有提交。有冲突的排在最前。
    changes: Vec<Change>,
    /// 修改过的文件总数，可能比 changes 列出的多。
    total: usize,
    conflicts: usize,
    /// 内容和远端一样，但有提交没推送（比如改了又改回来）。
    unpushed: bool,
    /// 上次同步成功的时间，毫秒。
    last_sync: Option<u64>,
}

fn status(dir: &Path) -> Result<Status> {
    let Some(repo) = open(dir)? else { return Ok(Status::default()) };
    let Some(remote) = remote_url(&repo) else { return Ok(Status::default()) };
    let mut changes = changes(&repo)?;
    changes.sort_by_key(|c| !c.conflict);
    let total = changes.len();
    let conflicts = changes.iter().filter(|c| c.conflict).count();
    changes.truncate(LIST_LIMIT.max(conflicts));
    let (head, upstream) = (head_commit(&repo).map(|c| c.id()), upstream_commit(&repo).map(|c| c.id()));
    let unpushed = match (head, upstream) {
        (Some(head), Some(up)) => repo.graph_ahead_behind(head, up).map_err(text)?.0 > 0,
        (head, _) => head.is_some(),
    };
    Ok(Status {
        remote: Some(remote),
        username: setting(&repo, USERNAME),
        platform: platform_of(&repo),
        last_sync: setting(&repo, LAST_SYNC).and_then(|t| t.parse().ok()),
        changes,
        total,
        conflicts,
        unpushed,
    })
}

/// 笔记目录和“两边最后一致的版本”之间的差别，也就是这台手机上的修改。
fn changes(repo: &Repository) -> Result<Vec<Change>> {
    let base = match (head_commit(repo), upstream_commit(repo)) {
        (Some(head), Some(up)) => repo.merge_base(head.id(), up.id()).ok(),
        _ => None,
    };
    let tree = base
        .and_then(|id| repo.find_commit(id).ok())
        .map(|c| c.tree())
        .transpose()
        .map_err(text)?;
    let mut options = DiffOptions::new();
    options.include_untracked(true).recurse_untracked_dirs(true).show_untracked_content(true).context_lines(0);
    let diff = repo.diff_tree_to_workdir(tree.as_ref(), Some(&mut options)).map_err(text)?;
    let root = repo.workdir().ok_or("笔记本目录不见了")?;
    let mut list = Vec::new();
    for (i, delta) in diff.deltas().enumerate() {
        let gone = delta.status() == Delta::Deleted;
        let file = if gone { delta.old_file() } else { delta.new_file() };
        let Some(path) = file.path().filter(|p| !temporary(p)) else { continue };
        let conflict = !gone && has_marks(&root.join(path));
        let (added, removed) = if i < LIST_LIMIT {
            let patch = git2::Patch::from_diff(&diff, i).map_err(text)?;
            patch.map_or(Ok((0, 0)), |p| p.line_stats().map(|(_, a, d)| (a, d))).map_err(text)?
        } else {
            (0, 0)
        };
        list.push(Change { path: path.to_string_lossy().into_owned(), added, removed, gone, conflict });
    }
    Ok(list)
}

/// 存盘用的临时文件和系统文件，不进仓库。
fn temporary(path: &Path) -> bool {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    name.starts_with(".ideanote-save-") || name.starts_with(".ideanote-rotate-") || name == ".DS_Store"
}

/// 文件里还有没选完的冲突。
fn has_marks(path: &Path) -> bool {
    if !fs::metadata(path).is_ok_and(|m| m.is_file() && m.len() <= MAX_NOTE_BYTES) {
        return false;
    }
    let Ok(bytes) = fs::read(path) else { return false };
    let mut open = 0;
    for line in bytes.split(|b| *b == b'\n') {
        let line = line.strip_suffix(b"\r").unwrap_or(line);
        match open {
            0 => open = mark_size(line, b'<', OURS),
            size if mark_size(line, b'>', THEIRS) == size => return true,
            _ => {}
        }
    }
    false
}

/// 这一行是 `<<<<<<< 本机` 这样的标记时，返回符号的个数，否则是 0。
fn mark_size(line: &[u8], symbol: u8, label: &str) -> usize {
    let size = line.iter().take_while(|b| **b == symbol).count();
    if size >= 7 && line[size..].strip_prefix(b" ") == Some(label.as_bytes()) { size } else { 0 }
}

/* ---------------------------------- 提交 --------------------------------- */

/// 把笔记目录的现状提交到本地，返回有没有新的提交。
fn commit(repo: &Repository, message: &str) -> Result<bool> {
    finish_applying(repo)?;
    let mut index = repo.index().map_err(text)?;
    // 新建、修改和删除都包括，.gitignore 照常生效。
    let mut skip = |path: &Path, _: &[u8]| i32::from(temporary(path));
    index.add_all(["*"], IndexAddOption::DEFAULT, Some(&mut skip)).map_err(text)?;
    index.write().map_err(text)?;
    let tree = repo.find_tree(index.write_tree().map_err(text)?).map_err(text)?;
    let head = head_commit(repo);
    match &head {
        Some(head) if head.tree_id() == tree.id() => return Ok(false),
        None if tree.is_empty() => return Ok(false),
        _ => {}
    }
    let who = signature(repo)?;
    let parents: Vec<_> = head.iter().collect();
    repo.commit(Some("HEAD"), &who, &who, message, &tree, &parents).map_err(text)?;
    Ok(true)
}

/* ---------------------------------- 合并 --------------------------------- */

#[derive(Serialize, Debug, PartialEq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Merged {
    /// 远端没有新内容。
    Same,
    /// 笔记目录换成了合并后的内容。
    Updated,
    /// 远端改了正在编辑的笔记，等编辑完再合并。
    Deferred,
    /// 上次的冲突还没选完，先不合并新的内容。
    Unresolved,
}

/// 提交本机的修改，再把拉取到的内容合并进来。`editing` 是正在编辑的笔记。
fn merge(repo: &Repository, message: &str, editing: Option<&Path>) -> Result<Merged> {
    // 提交之后、写文件之前笔记又变了，检出会拒绝覆盖；重新提交一次再合并。
    for _ in 0..3 {
        commit(repo, message)?;
        let Some(theirs) = upstream_commit(repo) else { return Ok(Merged::Same) };
        let Some(ours) = head_commit(repo) else {
            return apply(repo, theirs.id()).map(|_| Merged::Updated).map_err(text);
        };
        if changes(repo)?.iter().any(|c| c.conflict) {
            return Ok(Merged::Unresolved);
        }
        let base = repo.merge_base(ours.id(), theirs.id()).ok();
        if base == Some(theirs.id()) {
            return Ok(Merged::Same);
        }
        let target = if base == Some(ours.id()) { theirs.id() } else { merged_commit(repo, &ours, &theirs)? };
        if let Some(note) = editing {
            let at = |id: Oid| -> Option<Oid> {
                Some(repo.find_commit(id).ok()?.tree().ok()?.get_path(note).ok()?.id())
            };
            if at(ours.id()) != at(target) {
                return Ok(Merged::Deferred);
            }
        }
        match apply(repo, target) {
            Ok(()) => return Ok(Merged::Updated),
            Err(e) if e.code() == ErrorCode::Conflict => continue,
            Err(e) => return Err(text(e)),
        }
    }
    Err("笔记正在被修改，稍后再同步".into())
}

/// 在内存里合并出一个新提交，这时还没有动笔记目录和分支。
fn merged_commit(repo: &Repository, ours: &Commit, theirs: &Commit) -> Result<Oid> {
    let mut index = repo.merge_commits(ours, theirs, None).map_err(text)?;
    settle(repo, &mut index)?;
    let tree = repo.find_tree(index.write_tree_to(repo).map_err(text)?).map_err(text)?;
    let who = signature(repo)?;
    let message = format!("Merge remote-tracking branch 'origin/{}'", short(&branch_ref(repo)?));
    repo.commit(None, &who, &who, &message, &tree, &[ours, theirs]).map_err(text)
}

/// 处理合并不了的文件，原则是两边的内容都留下：
/// - 文字：两边都写进文件，用冲突标记隔开；
/// - 图片等：保留本机的，远端的另存一份；
/// - .ideanote 里的数据（加密口令、分享记录）：插入标记会让整个文件失效，
///   所以用远端的，本机的另存一份；
/// - 一边删了、一边改了：保留改过的。
fn settle(repo: &Repository, index: &mut Index) -> Result<()> {
    let conflicts: Vec<_> = index.conflicts().map_err(text)?.collect::<Result<_, _>>().map_err(text)?;
    for conflict in conflicts {
        for side in [&conflict.ancestor, &conflict.our, &conflict.their].into_iter().flatten() {
            let _ = index.conflict_remove(&path_of(side));
        }
        match (conflict.our, conflict.their) {
            (Some(our), Some(their)) if our.id == their.id => put(index, our)?,
            (Some(our), Some(their)) => {
                let internal = our.path.starts_with(b".ideanote/");
                if internal || is_binary(repo, &our) || is_binary(repo, &their) {
                    let (keep, mut other, tag) = if internal { (their, our, OURS) } else { (our, their, THEIRS) };
                    other.path = beside(index, &keep.path, tag);
                    put(index, keep)?;
                    put(index, other)?;
                } else {
                    put(index, marked(repo, conflict.ancestor, our, their)?)?;
                }
            }
            (Some(one), None) | (None, Some(one)) => put(index, one)?,
            (None, None) => {}
        }
    }
    Ok(())
}

fn marked(repo: &Repository, ancestor: Option<IndexEntry>, our: IndexEntry, their: IndexEntry) -> Result<IndexEntry> {
    let base = match ancestor {
        Some(base) => base,
        // 两边各自新建了同名文件，没有共同的旧版本，当作从空文件改起。
        None => IndexEntry { id: repo.blob(b"").map_err(text)?, ..entry(&our) },
    };
    let mut options = MergeFileOptions::new();
    options.our_label(OURS).their_label(THEIRS).style_standard(true).marker_size(marker_size(repo, &[&our, &their])?);
    let result = repo.merge_file_from_index(&base, &our, &their, Some(&mut options)).map_err(text)?;
    let id = repo.blob(result.content()).map_err(text)?;
    Ok(IndexEntry { id, ..our })
}

/// 标记一般是 7 个符号。正文里有同样长的一行等号（标题的下划线）时加长，免得分不清。
fn marker_size(repo: &Repository, sides: &[&IndexEntry]) -> Result<u16> {
    let mut size = 7;
    for side in sides {
        let blob = repo.find_blob(side.id).map_err(text)?;
        for line in blob.content().split(|b| *b == b'\n') {
            let line = line.strip_suffix(b"\r").unwrap_or(line);
            if line.len() >= size && line.len() < 200 && line.iter().all(|b| *b == b'=') {
                size = line.len() + 1;
            }
        }
    }
    Ok(size as u16)
}

fn entry(e: &IndexEntry) -> IndexEntry {
    IndexEntry { path: e.path.clone(), ..*e }
}

fn put(index: &mut Index, mut e: IndexEntry) -> Result<()> {
    // 远端把同名的文件改成了文件夹时，给文件换个名字，两边都留得下。
    let folder = [e.path.as_slice(), b"/"].concat();
    if index.iter().any(|i| i.path.starts_with(&folder)) {
        e.path = beside(index, &e.path, OURS);
    }
    // 高位里有冲突的阶段号，清掉才是普通文件。
    e.flags = 0;
    e.flags_extended = 0;
    index.add(&e).map_err(text)
}

fn path_of(e: &IndexEntry) -> PathBuf {
    PathBuf::from(String::from_utf8_lossy(&e.path).into_owned())
}

/// “图.png” → “图（远端）.png”，已经有了就加序号。
fn beside(index: &Index, path: &[u8], tag: &str) -> Vec<u8> {
    let path = String::from_utf8_lossy(path).into_owned();
    let start = path.rfind('/').map_or(0, |i| i + 1);
    let dot = path[start..].rfind('.').filter(|i| *i > 0).map_or(path.len(), |i| start + i);
    (1..)
        .map(|n| {
            let tag = if n == 1 { tag.to_string() } else { format!("{tag} {n}") };
            format!("{}（{tag}）{}", &path[..dot], &path[dot..])
        })
        .find(|name| index.get_path(Path::new(name), 0).is_none())
        .unwrap()
        .into_bytes()
}

fn is_binary(repo: &Repository, e: &IndexEntry) -> bool {
    repo.find_blob(e.id).map_or(true, |b| b.is_binary())
}

/// 把笔记目录和分支换到新的提交。先写文件再动分支：反过来的话，中途被结束后，
/// 还没换的旧文件会被当成本机的修改，把远端的内容改回去。
fn apply(repo: &Repository, target: Oid) -> Result<(), git2::Error> {
    let note = repo.path().join(APPLYING);
    let _ = fs::write(&note, target.to_string());
    let result = checkout(repo, target, false).and_then(|_| point_to(repo, target));
    let _ = fs::remove_file(&note);
    result
}

fn checkout(repo: &Repository, target: Oid, force: bool) -> Result<(), git2::Error> {
    let tree = repo.find_object(target, Some(ObjectType::Commit))?;
    let mut options = CheckoutBuilder::new();
    options.safe().allow_conflicts(force);
    repo.checkout_tree(&tree, Some(&mut options))
}

fn point_to(repo: &Repository, target: Oid) -> Result<(), git2::Error> {
    let name = repo.find_reference("HEAD")?.symbolic_target().unwrap_or("refs/heads/main").to_string();
    repo.reference(&name, target, true, "sync").map(|_| ())
}

/// 上次写文件写到一半就被系统结束了：接着写完。已经写好的文件不受影响。
fn finish_applying(repo: &Repository) -> Result<()> {
    let note = repo.path().join(APPLYING);
    let Ok(saved) = fs::read_to_string(&note) else { return Ok(()) };
    if let Some(target) = Oid::from_str(saved.trim()).ok().filter(|id| repo.find_commit(*id).is_ok()) {
        let head = head_commit(repo).map(|c| c.id());
        let newer = head.is_none_or(|head| repo.graph_descendant_of(target, head).unwrap_or(false));
        if newer {
            checkout(repo, target, true).and_then(|_| point_to(repo, target)).map_err(text)?;
        }
    }
    fs::remove_file(&note).map_err(|e| e.to_string())
}

/* ---------------------------------- 联网 --------------------------------- */

#[derive(Serialize, Clone)]
pub struct Progress {
    received: usize,
    total: usize,
    bytes: usize,
}

struct Login {
    username: String,
    token: String,
    /// 用平台账号登录，不是手填的令牌。
    platform: Option<Platform>,
}

impl Login {
    fn from_account(platform: Platform, url: &str, spare: Duration) -> Result<Login> {
        let (username, token) = accounts::git_login(platform, url, spare)?;
        Ok(Login { username, token, platform: Some(platform) })
    }
}

/// 拉取时令牌剩得不多就先续期，免得同步到一半、应用被切到后台时才续：那时系统随时会停掉应用，
/// 旧的已经作废、新的还没存下，就只能重新登录了。
const FETCH_SPARE: Duration = Duration::from_secs(3600);
const PUSH_SPARE: Duration = Duration::from_secs(60);

fn platform_of(repo: &Repository) -> Option<Platform> {
    Platform::from_key(&setting(repo, ACCOUNT)?)
}

fn login_of(repo: &Repository, spare: Duration) -> Result<Option<Login>> {
    if let Some(platform) = platform_of(repo) {
        return remote_url(repo).map(|url| Login::from_account(platform, &url, spare)).transpose();
    }
    let (Some(url), Some(username)) = (remote_url(repo), setting(repo, USERNAME)) else { return Ok(None) };
    let token = tokens::load(&account(&url, &username))?;
    Ok(token.map(|token| Login { username, token, platform: None }))
}

fn account(url: &str, username: &str) -> String {
    format!("{username}@{}", host(url))
}

/// 这个笔记本手填的令牌在钥匙串里的条目名。用平台账号的没有。
pub fn token_of(dir: &Path) -> Option<String> {
    let repo = Repository::open(dir).ok()?;
    if platform_of(&repo).is_some() {
        return None;
    }
    Some(account(&remote_url(&repo)?, &setting(&repo, USERNAME)?))
}

fn pair(login: &Option<Login>) -> Option<(&str, &str)> {
    login.as_ref().map(|l| (l.username.as_str(), l.token.as_str()))
}

/// 给用户看的失败原因。用平台账号登录时，没有“令牌”可以检查，要说清楚去哪里处理。
fn why(login: &Option<Login>, failure: Failure) -> String {
    match login {
        Some(Login { platform: Some(platform), token, .. }) if [401, 403, 404].contains(&failure.refused) =>
            accounts::refused(*platform, token),
        _ => failure.into(),
    }
}

/// 拉取一个分支。`branch` 为空时用远端的默认分支。返回分支名；远端是空仓库时返回 None。
fn fetch(
    repo: &Repository,
    branch: Option<&str>,
    login: &Option<Login>,
    on_progress: &dyn Fn(Progress),
) -> Result<Option<String>> {
    with_login(pair(login), || {
        let mut remote = repo.find_remote("origin")?;
        // 不用 connection.list()：git2 0.20 遇到空仓库会在里面崩溃。
        let default = match branch {
            Some(b) => Some(b.to_string()),
            None => {
                let connection = remote.connect_auth(Direction::Fetch, None, None)?;
                let found = connection.default_branch();
                found.ok().and_then(|b| b.as_str().map(|b| short(b).to_string()))
            }
        };
        let mut callbacks = RemoteCallbacks::new();
        callbacks.transfer_progress(|p| {
            on_progress(Progress { received: p.received_objects(), total: p.total_objects(), bytes: p.received_bytes() });
            true
        });
        let mut options = FetchOptions::new();
        options.remote_callbacks(callbacks).download_tags(AutotagOption::None);
        // 不知道默认分支：可能是空仓库，也可能是它指向了不存在的分支，全部拉下来再挑。
        let name = default.as_deref().unwrap_or("*");
        remote.fetch(&[format!("+refs/heads/{name}:refs/remotes/origin/{name}")], Some(&mut options), None)?;
        let names = repo.references_glob(&format!("refs/remotes/origin/{name}"))?;
        let names: Vec<String> = names
            .flatten()
            .filter_map(|r| r.name()?.strip_prefix("refs/remotes/origin/").map(String::from))
            .collect();
        let known = ["main", "master"].into_iter().find(|b| names.iter().any(|n| n == b));
        Ok(known.map(String::from).or_else(|| names.into_iter().next()))
    })
    .map_err(|e| why(login, e))
}

#[derive(Serialize, Debug, PartialEq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Pushed {
    Done,
    /// 刚刚有别的设备推送过，要重新拉取。
    Rejected,
    /// 还有冲突没选完，不推送。
    Unresolved,
}

fn push(repo: &Repository, login: &Option<Login>) -> Result<Pushed> {
    if changes(repo)?.iter().any(|c| c.conflict) {
        return Ok(Pushed::Unresolved);
    }
    let Some(head) = head_commit(repo) else { return Ok(Pushed::Done) };
    if let Some(up) = upstream_commit(repo) {
        if repo.graph_ahead_behind(head.id(), up.id()).map_err(text)?.0 == 0 {
            return Ok(Pushed::Done);
        }
    }
    let branch = branch_ref(repo)?;
    let refused = std::cell::RefCell::new(None);
    let result = with_login(pair(login), || {
        let mut callbacks = RemoteCallbacks::new();
        callbacks.push_update_reference(|_, status| {
            *refused.borrow_mut() = status.map(String::from);
            Ok(())
        });
        let mut options = PushOptions::new();
        options.remote_callbacks(callbacks);
        repo.find_remote("origin")?.push(&[format!("{branch}:{branch}")], Some(&mut options))
    });
    let behind = |m: &str| ["fetch first", "non-fast-forward", "failed to update ref", "cannot lock ref"].iter().any(|s| m.contains(s));
    match (result, refused.into_inner()) {
        (Ok(()), None) => Ok(Pushed::Done),
        (Ok(()), Some(reason)) if behind(&reason) => Ok(Pushed::Rejected),
        (Ok(()), Some(reason)) => Err(format!("远程仓库没有接受这次推送：{reason}")),
        (Err(e), _) if e.git.code() == ErrorCode::NotFastForward => Ok(Pushed::Rejected),
        (Err(e), _) => Err(why(login, e)),
    }
}

/* -------------------------------- 克隆和关联 ------------------------------- */

struct Address {
    url: String,
    login: Option<Login>,
}

/// 检查地址。粘贴的地址里带着用户名和令牌时拆出来，不能留在 .git/config 里。
fn address(url: &str, username: &str, token: &str) -> Result<Address> {
    let url = url.trim().trim_end_matches('/');
    let (scheme, rest) = url.split_once("://").ok_or("填写以 https:// 开头的仓库地址")?;
    let (inline, rest) = match rest.split_once('/') {
        Some((server, path)) => match server.rsplit_once('@') {
            Some((user, server)) => (Some(user.to_string()), format!("{server}/{path}")),
            None => (None, rest.to_string()),
        },
        None => return Err("仓库地址不完整".into()),
    };
    // 调试时允许连本机的测试服务器；其他情况下 HTTP 会把令牌明文发出去。
    let local = cfg!(debug_assertions) && ["localhost", "127.0.0.1"].contains(&host(&rest).split(':').next().unwrap_or(""));
    if !(scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("http") && local) {
        return Err("只支持 https:// 开头的仓库地址".into());
    }
    if host(&rest).is_empty() || rest.split('/').nth(1).unwrap_or("").is_empty() {
        return Err("仓库地址不完整".into());
    }
    let inline = inline.unwrap_or_default();
    let (inline_user, inline_token) = inline.split_once(':').unwrap_or((&inline, ""));
    let pick = |typed: &str, inline: &str| if typed.trim().is_empty() { inline.to_string() } else { typed.trim().to_string() };
    let (username, token) = (pick(username, inline_user), pick(token, inline_token));
    let login = match (username.is_empty(), token.is_empty()) {
        (_, true) => None,
        (true, false) => return Err("填写令牌所属的用户名".into()),
        (false, false) => Some(Login { username, token, platform: None }),
    };
    Ok(Address { url: format!("{}://{rest}", scheme.to_ascii_lowercase()), login })
}

/// 用户填的登录信息，或者用登录好的平台账号。
fn address_for(url: &str, username: &str, token: &str, platform: Option<Platform>) -> Result<Address> {
    let Some(platform) = platform else {
        return address(url, username, token);
    };
    let plain = address(url, "", "")?;
    Ok(Address { login: Some(Login::from_account(platform, &plain.url, FETCH_SPARE)?), ..plain })
}

fn repo_name(url: &str) -> String {
    let last = url.rsplit('/').next().unwrap_or("");
    last.strip_suffix(".git").unwrap_or(last).to_string()
}

/// 比较两个地址是不是同一个仓库。
fn same_repo(a: &str, b: &str) -> bool {
    let plain = |u: &str| u.trim_end_matches('/').trim_end_matches(".git").to_lowercase();
    plain(a) == plain(b)
}

fn init(dir: &Path) -> Result<Repository> {
    let mut options = RepositoryInitOptions::new();
    options.initial_head("main");
    Repository::init_opts(dir, &options).map_err(text)
}

fn set_origin(repo: &Repository, address: &Address) -> Result<()> {
    if remote_url(repo).is_some() {
        repo.remote_set_url("origin", &address.url).map_err(text)?;
    } else {
        repo.remote("origin", &address.url).map_err(text)?;
    }
    let mut config = repo.config().map_err(text)?;
    let platform = address.login.as_ref().and_then(|l| l.platform);
    let username = address.login.as_ref().filter(|l| l.platform.is_none()).map(|l| l.username.as_str());
    for (key, value) in [(USERNAME, username), (ACCOUNT, platform.map(Platform::key))] {
        match value {
            Some(value) => config.set_str(key, value).map_err(text)?,
            None => drop(config.remove(key)),
        }
    }
    Ok(())
}

/// 让本地分支和远端默认分支同名。
fn use_branch(repo: &Repository, branch: &str) -> Result<()> {
    if short(&branch_ref(repo)?) == branch {
        return Ok(());
    }
    match repo.head().ok() {
        Some(head) => git2::Branch::wrap(head).rename(branch, true).map(|_| ()).map_err(text),
        None => repo.set_head(&format!("refs/heads/{branch}")).map_err(text),
    }
}

/// 克隆到临时目录，全部完成后才改成正式的名字，中断了也不会出现半个笔记本。
fn clone(root: &Path, address: &Address, on_progress: &dyn Fn(Progress)) -> Result<PathBuf> {
    let name = repo_name(&address.url);
    let name = books::clean_name(&name).map_err(|_| "从仓库地址里看不出名字，检查地址".to_string())?;
    // 清掉上次被系统中断的克隆。只在启动后做一次，免得删掉另一个正在进行的。
    static CLEAN: std::sync::Once = std::sync::Once::new();
    CLEAN.call_once(|| {
        for old in fs::read_dir(root).into_iter().flatten().flatten() {
            if old.file_name().to_string_lossy().starts_with(CLONING) {
                let _ = fs::remove_dir_all(old.path());
            }
        }
    });
    let temp = tempfile::Builder::new().prefix(CLONING).tempdir_in(root).map_err(|e| format!("无法新建目录：{e}"))?;
    {
        let repo = init(temp.path())?;
        set_origin(&repo, address)?;
        if let Some(branch) = fetch(&repo, None, &address.login, on_progress)? {
            use_branch(&repo, &branch)?;
            let target = upstream_commit(&repo).ok_or("远程仓库没有内容")?.id();
            apply(&repo, target).map_err(text)?;
        }
        synced(&repo)?;
    }
    let owner = address.url.rsplit('/').nth(1).unwrap_or("").to_string();
    let dir = [name.clone(), format!("{owner}-{name}")]
        .into_iter()
        .chain((2..).map(|n| format!("{name} {n}")))
        .map(|n| root.join(n))
        .find(|d| !d.exists())
        .unwrap();
    fs::rename(temp.keep(), &dir).map_err(|e| format!("克隆失败：{e}"))?;
    Ok(dir)
}

const CLONING: &str = ".cloning-";

fn attach(dir: &Path, address: &Address) -> Result<()> {
    let repo = match open(dir)? {
        Some(repo) => repo,
        None => init(dir)?,
    };
    let before = remote_url(&repo);
    set_origin(&repo, address)?;
    match fetch(&repo, None, &address.login, &|_| {}) {
        Ok(Some(branch)) => use_branch(&repo, &branch),
        Ok(None) => Ok(()),
        Err(e) => {
            // 地址不对或没有权限：恢复原样，改好后可以再试。
            let _ = match before {
                Some(url) => repo.remote_set_url("origin", &url),
                None => repo.remote_delete("origin"),
            };
            Err(e)
        }
    }
}

fn synced(repo: &Repository) -> Result<()> {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64);
    repo.config().and_then(|mut c| c.set_i64(LAST_SYNC, now)).map_err(text)
}

/* ---------------------------------- 命令 --------------------------------- */

pub async fn blocking<T: Send + 'static>(run: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(run).await.map_err(|e| e.to_string())?
}

fn keep_token(address: &Address) -> Result<()> {
    // 平台账号的令牌由 accounts.rs 保管。
    address.login.as_ref().filter(|l| l.platform.is_none()).map_or(Ok(()), |l| tokens::save(&account(&address.url, &l.username), &l.token))
}

pub fn origin_of(dir: &Path) -> Option<String> {
    remote_url(&Repository::open(dir).ok()?)
}

#[tauri::command]
pub async fn git_status(path: PathBuf) -> Result<Status> {
    blocking(move || locked(&path, || status(&path))).await
}

#[tauri::command]
pub async fn git_commit(path: PathBuf, message: String) -> Result<bool> {
    blocking(move || locked(&path, || commit(&opened(&path)?, &message))).await
}

#[tauri::command]
pub async fn git_fetch(path: PathBuf) -> Result<()> {
    blocking(move || {
        let repo = opened(&path)?;
        let branch = branch_ref(&repo)?;
        fetch(&repo, Some(short(&branch)), &login_of(&repo, FETCH_SPARE)?, &|_| {}).map(|_| ())
    })
    .await
}

#[tauri::command]
pub async fn git_merge(path: PathBuf, message: String, editing: Option<PathBuf>) -> Result<Merged> {
    blocking(move || {
        let editing = editing.as_deref().and_then(|e| e.strip_prefix(&path).ok());
        locked(&path, || merge(&opened(&path)?, &message, editing))
    })
    .await
}

#[tauri::command]
pub async fn git_push(path: PathBuf) -> Result<Pushed> {
    blocking(move || {
        let repo = opened(&path)?;
        let result = push(&repo, &login_of(&repo, PUSH_SPARE)?)?;
        if result == Pushed::Done {
            locked(&path, || synced(&repo))?;
        }
        Ok(result)
    })
    .await
}

#[tauri::command]
pub async fn git_clone(
    app: AppHandle,
    url: String,
    username: String,
    token: String,
    platform: Option<Platform>,
    on_progress: Channel<Progress>,
) -> Result<Book> {
    blocking(move || {
        let root = books::root(&app)?;
        let address = address_for(&url, &username, &token, platform)?;
        if let Some(book) = books::all(&root)?.into_iter().find(|b| b.remote.as_deref().is_some_and(|r| same_repo(r, &address.url))) {
            return Err(format!("这个仓库已经是笔记本「{}」了", book.name));
        }
        let last = std::cell::Cell::new(None::<std::time::Instant>);
        let dir = clone(&root, &address, &|p| {
            // 每收到一个对象都会回调，界面不需要这么密。
            if p.received == p.total || last.get().is_none_or(|t| t.elapsed().as_millis() > 100) {
                last.set(Some(std::time::Instant::now()));
                let _ = on_progress.send(p);
            }
        })?;
        keep_token(&address)?;
        Ok(Book::at(&dir))
    })
    .await
}

/// 给本地笔记本关联远程仓库。内容由紧接着的一次同步合并和推送。
#[tauri::command]
pub async fn git_attach(path: PathBuf, url: String, username: String, token: String, platform: Option<Platform>) -> Result<()> {
    blocking(move || {
        let address = address_for(&url, &username, &token, platform)?;
        locked(&path, || attach(&path, &address))?;
        keep_token(&address)
    })
    .await
}

/// 令牌过期后换新的，或者改用平台账号。先连一次远端，确认可用再保存。
#[tauri::command]
pub async fn git_set_login(path: PathBuf, username: String, token: String, platform: Option<Platform>) -> Result<()> {
    blocking(move || {
        let repo = opened(&path)?;
        let url = remote_url(&repo).ok_or("这个笔记本还没有关联远程仓库")?;
        let address = address_for(&url, &username, &token, platform)?;
        if address.login.is_none() {
            return Err("填写用户名和访问令牌".into());
        }
        let branch = branch_ref(&repo)?;
        fetch(&repo, Some(short(&branch)), &address.login, &|_| {})?;
        locked(&path, || set_origin(&repo, &address))?;
        keep_token(&address)
    })
    .await
}

#[cfg(test)]
#[path = "git_tests.rs"]
mod tests;
