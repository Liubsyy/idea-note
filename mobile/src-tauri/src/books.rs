// 笔记本：每个笔记本是应用数据目录 notebooks/ 下的一个文件夹。
// 从 Git 克隆的仓库也放在这里。
//
// 只向界面返回当前的绝对路径，从不把它存下来：iOS 更新应用后，应用目录会变。

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager};

#[derive(Serialize)]
pub struct Book {
    pub name: String,
    path: String,
    /// 关联的远程仓库地址，只存在手机上的笔记本没有。
    pub remote: Option<String>,
}

impl Book {
    pub fn at(dir: &Path) -> Self {
        Book {
            name: dir.file_name().unwrap_or_default().to_string_lossy().into_owned(),
            path: dir.to_string_lossy().into_owned(),
            remote: crate::git::origin_of(dir),
        }
    }
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Entry {
    name: String,
    path: String,
    is_dir: bool,
    /// 最后修改时间，毫秒。
    mtime: u64,
    /// 文件夹里直接有几项。
    items: usize,
    /// 没完成的任务数。
    todos: usize,
    /// 有加密内容。
    locked: bool,
}

/// 最近打开或改过的一篇笔记。
#[derive(Serialize, Debug)]
pub struct Recent {
    path: String,
    /// 最后一次打开或修改的时间，取较晚的。
    at: u64,
    /// 正文第一句，原样的 Markdown。
    line: String,
    todos: usize,
    locked: bool,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Tag {
    name: String,
    /// 有几篇笔记用了它。
    count: usize,
}

#[derive(Serialize, Debug)]
pub struct Overview {
    recent: Vec<Recent>,
    tags: Vec<Tag>,
}

#[derive(Serialize)]
pub struct Folder {
    name: String,
    path: String,
    depth: usize,
}

pub fn root(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("notebooks");
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建笔记本目录：{e}"))?;
    Ok(dir)
}

/// 点开头的是 .git、.ideanote 等内部文件，手机上不显示。
fn hidden(name: &str) -> bool {
    name.starts_with('.')
}

fn is_markdown(name: &str) -> bool {
    let name = name.to_lowercase();
    name.ends_with(".md") || name.ends_with(".markdown")
}

/// 文件夹名、文件名不能带路径分隔符，也不能是隐藏文件。
pub fn clean_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("请填写名字".into());
    }
    if hidden(name) || name.contains(['/', '\\', ':', '\0']) {
        return Err("名字不能以点开头，也不能包含 / \\ :".into());
    }
    Ok(name.to_string())
}

#[tauri::command]
pub async fn books_list(app: AppHandle) -> Result<Vec<Book>, String> {
    let root = root(&app)?;
    // 上次删到一半就被系统结束的，启动后接着删完。
    static CLEAN: std::sync::Once = std::sync::Once::new();
    CLEAN.call_once(|| {
        let root = root.clone();
        std::thread::spawn(move || sweep(&root));
    });
    #[cfg(debug_assertions)]
    seed_samples(&root);
    all(&root)
}

pub fn all(root: &Path) -> Result<Vec<Book>, String> {
    let mut books: Vec<Book> = fs::read_dir(root)
        .map_err(|e| e.to_string())?
        .flatten()
        .filter(|e| e.path().is_dir() && !hidden(&e.file_name().to_string_lossy()))
        .map(|e| Book::at(&e.path()))
        .collect();
    books.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(books)
}

#[tauri::command]
pub async fn book_create(app: AppHandle, name: String) -> Result<Book, String> {
    let name = clean_name(&name)?;
    let dir = root(&app)?.join(&name);
    if dir.exists() {
        return Err("已经有同名的笔记本".into());
    }
    fs::create_dir(&dir).map_err(|e| format!("新建笔记本失败：{e}"))?;
    Ok(Book::at(&dir))
}

/// 目录名就是笔记本的名字。同步正在进行时由界面拦住。
#[tauri::command]
pub async fn book_rename(app: AppHandle, name: String, new_name: String) -> Result<Book, String> {
    crate::git::blocking(move || {
        let book = rename(&root(&app)?, &name, &new_name)?;
        crate::shares::book_renamed(&app, &name, &book.name)?;
        Ok(book)
    })
    .await
}

fn rename(root: &Path, name: &str, new_name: &str) -> Result<Book, String> {
    use std::os::unix::fs::MetadataExt;
    let new_name = clean_name(new_name)?;
    let book = all(root)?.into_iter().find(|b| b.name == name).ok_or("找不到这个笔记本")?;
    let (from, to) = (PathBuf::from(&book.path), root.join(&new_name));
    // 只改大小写时，有的文件系统会说新名字已经存在，其实就是它自己。
    let id = |p: &Path| fs::metadata(p).ok().map(|m| (m.dev(), m.ino()));
    if to.exists() && id(&to) != id(&from) {
        return Err("已经有同名的笔记本".into());
    }
    crate::git::locked(&from, || fs::rename(&from, &to)).map_err(|e| format!("重命名失败：{e}"))?;
    Ok(Book::at(&to))
}

const REMOVING: &str = ".removing-";

/// 只删手机上的这一份，远程仓库不受影响。
#[tauri::command]
pub async fn book_remove(app: AppHandle, name: String) -> Result<(), String> {
    crate::git::blocking(move || {
        remove(&root(&app)?, &name)?;
        crate::shares::book_removed(&app, &name)
    })
    .await
}

/// 先改成隐藏的名字再删：改名一步完成，中途被结束也不会留下半个笔记本，正在进行的同步也写不回来。
fn remove(root: &Path, name: &str) -> Result<(), String> {
    // 只认列表里有的，传什么名字都碰不到别的目录。
    let book = all(root)?.into_iter().find(|b| b.name == name).ok_or("找不到这个笔记本")?;
    let dir = PathBuf::from(&book.path);
    let token = crate::git::token_of(&dir);
    let key = crate::crypto::key_mark(&dir);
    let gone = tempfile::Builder::new()
        .prefix(REMOVING)
        .tempdir_in(root)
        .map_err(|e| format!("删除失败：{e}"))?
        .keep();
    crate::git::locked(&dir, || fs::rename(&dir, gone.join("book"))).map_err(|e| {
        let _ = fs::remove_dir(&gone);
        format!("删除失败：{e}")
    })?;
    // 没删干净的话，下次启动时再删。
    let _ = fs::remove_dir_all(&gone);
    // 手填的令牌按用户名和网站保存，别的笔记本可能还在用。
    if let Some(token) = token {
        let used = all(root)?.iter().any(|b| crate::git::token_of(Path::new(&b.path)).as_ref() == Some(&token));
        if !used {
            let _ = crate::tokens::delete(&token);
        }
    }
    // 面容、指纹解锁用的密钥也一样：同一个仓库可能克隆了两份。
    if let Some(key) = key {
        if !all(root)?.iter().any(|b| crate::crypto::key_mark(Path::new(&b.path)).as_ref() == Some(&key)) {
            crate::biometry::forget(&key);
        }
    }
    Ok(())
}

fn sweep(root: &Path) {
    for old in fs::read_dir(root).into_iter().flatten().flatten() {
        if old.file_name().to_string_lossy().starts_with(REMOVING) {
            let _ = fs::remove_dir_all(old.path());
        }
    }
}

/// 一个目录里的内容。界面按拼音排序，这里不排。
#[tauri::command]
pub async fn browse(path: String) -> Result<Vec<Entry>, String> {
    tauri::async_runtime::spawn_blocking(move || read_entries(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

fn read_entries(dir: &Path) -> Result<Vec<Entry>, String> {
    let mut entries = Vec::new();
    for item in fs::read_dir(dir)
        .map_err(|e| format!("打不开这个目录：{e}"))?
        .flatten()
    {
        let name = item.file_name().to_string_lossy().into_owned();
        if hidden(&name) {
            continue;
        }
        let path = item.path();
        let Ok(meta) = fs::metadata(&path) else { continue };
        let mtime = mtime_ms(&meta);
        let (mut todos, mut locked) = (0, false);
        if meta.is_file() && is_markdown(&name) {
            if let Some(text) = fs::read(&path).ok().and_then(crate::encoding::decode_text) {
                (todos, locked) = inspect(&text);
            }
        }
        entries.push(Entry {
            is_dir: meta.is_dir(),
            items: if meta.is_dir() { count_items(&path) } else { 0 },
            path: path.to_string_lossy().into_owned(),
            name,
            mtime,
            todos,
            locked,
        });
    }
    Ok(entries)
}

fn mtime_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as u64)
}

const RECENT_NOTES: usize = 5;
/// 更大的文件不读内容，和搜索一致。
const MAX_READ_BYTES: u64 = 2 * 1024 * 1024;

/// 最近打开或改过的笔记，以及笔记里用到的标签。
/// opened 是界面记下的打开时间：相对笔记本的路径 → 毫秒。
#[tauri::command]
pub async fn book_overview(path: String, opened: HashMap<String, u64>) -> Result<Overview, String> {
    tauri::async_runtime::spawn_blocking(move || overview(Path::new(&path), &opened))
        .await
        .map_err(|e| e.to_string())
}

fn overview(dir: &Path, opened: &HashMap<String, u64>) -> Overview {
    let mut notes = Vec::new();
    collect_notes(dir, 0, &mut notes);
    for (path, at, _) in &mut notes {
        let within = path.strip_prefix(dir).unwrap_or(path).to_string_lossy();
        *at = (*at).max(opened.get(within.as_ref()).copied().unwrap_or(0));
    }
    notes.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    let mut recent = Vec::new();
    let mut tags = HashMap::<String, usize>::new();
    for (path, at, size) in notes {
        let text = (size <= MAX_READ_BYTES)
            .then(|| fs::read(&path).ok().and_then(crate::encoding::decode_text))
            .flatten()
            .unwrap_or_default();
        for tag in tags_in(&text) {
            *tags.entry(tag).or_default() += 1;
        }
        if recent.len() < RECENT_NOTES {
            let (todos, locked) = inspect(&text);
            recent.push(Recent {
                path: path.to_string_lossy().into_owned(),
                at,
                line: first_line(&text),
                todos,
                locked,
            });
        }
    }
    let mut tags: Vec<_> = tags.into_iter().map(|(name, count)| Tag { name, count }).collect();
    tags.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.name.cmp(&b.name)));
    Overview { recent, tags }
}

fn collect_notes(dir: &Path, depth: usize, out: &mut Vec<(PathBuf, u64, u64)>) {
    if depth > 16 {
        return;
    }
    let Ok(items) = fs::read_dir(dir) else { return };
    for item in items.flatten() {
        let name = item.file_name().to_string_lossy().into_owned();
        if hidden(&name) {
            continue;
        }
        let Ok(meta) = item.metadata() else { continue };
        if meta.is_dir() {
            collect_notes(&item.path(), depth + 1, out);
        } else if meta.is_file() && is_markdown(&name) {
            out.push((item.path(), mtime_ms(&meta), meta.len()));
        }
    }
}

/// 写成 `#标签` 的标签，一篇里重复的只算一次。
fn tags_in(text: &str) -> std::collections::HashSet<String> {
    let mut tags = std::collections::HashSet::new();
    outside_fences(text, |line| {
        for part in line.split('`').skip(1).step_by(2) {
            let Some(name) = part.strip_prefix('#') else { continue };
            if !name.is_empty() && !name.contains(|c: char| c == '#' || c.is_whitespace()) {
                tags.insert(part.to_string());
            }
        }
    });
    tags
}

/// 正文第一句；没有正文时依次用第一条列表、表格第一行或小标题、大标题。
fn first_line(text: &str) -> String {
    let (mut body, mut item, mut other, mut title) = (None, None, None, None);
    let mut front = text.starts_with("---\n") || text.starts_with("---\r\n");
    let mut first = true;
    let mut math = false;
    outside_fences(text, |line| {
        if std::mem::take(&mut first) && front {
            return;
        }
        if front {
            front = line.trim_end() != "---";
            return;
        }
        // 公式块：$$ 单独成行时，到下一个 $$ 为止都跳过。
        if line.starts_with("$$") || math {
            math ^= line.matches("$$").count() % 2 == 1;
            return;
        }
        let only_tags = line.split('`').step_by(2).all(|s| s.trim().is_empty()) && line.contains("`#");
        // 引用和提示框的第一行往往只有标记，如 > [!NOTE]。
        let quoted = line.trim_start_matches(['>', ' ']).trim();
        if quoted.is_empty() || (line.starts_with('>') && quoted.starts_with("[!") && quoted.ends_with(']')) || only_tags || line.starts_with('<') || line.starts_with("![") || line.starts_with("---") {
            return;
        }
        if line.starts_with("# ") {
            title.get_or_insert_with(|| line.to_string());
        } else if line.starts_with(['#', '|']) {
            other.get_or_insert_with(|| line.to_string());
        } else if ["- ", "* ", "+ "].iter().any(|p| line.starts_with(p)) {
            item.get_or_insert_with(|| line.to_string());
        } else {
            body.get_or_insert_with(|| line.to_string());
        }
    });
    body.or(item).or(other).or(title).unwrap_or_default().chars().take(200).collect()
}

/// 未完成的任务数，以及有没有加密内容。代码块里的示例不算。
fn inspect(text: &str) -> (usize, bool) {
    let mut todos = 0;
    let locked = outside_fences(text, |line| {
        if ["- [ ] ", "* [ ] ", "+ [ ] "].iter().any(|p| line.starts_with(p)) {
            todos += 1;
        }
    });
    (todos, locked)
}

/// 逐行读代码块以外的内容（去掉行首空白），返回有没有加密块。
fn outside_fences(text: &str, mut each: impl FnMut(&str)) -> bool {
    let mut locked = false;
    let mut fence: Option<(char, usize)> = None;
    for line in text.lines() {
        let line = line.trim_start();
        let mark = line.chars().next().filter(|c| matches!(c, '`' | '~'));
        let run = mark.map_or(0, |m| line.chars().take_while(|c| *c == m).count());
        match (fence, mark) {
            (Some((m, n)), Some(c)) if c == m && run >= n && line[run..].trim().is_empty() => {
                fence = None;
                continue;
            }
            (Some(_), _) => continue,
            (None, Some(c)) if run >= 3 => {
                locked |= line[run..].trim_start().starts_with("secret");
                fence = Some((c, run));
                continue;
            }
            _ => {}
        }
        each(line);
    }
    locked
}

fn count_items(dir: &Path) -> usize {
    fs::read_dir(dir).map_or(0, |items| {
        items.flatten().filter(|i| !hidden(&i.file_name().to_string_lossy())).count()
    })
}

/// 笔记本里的所有文件夹，供“移到”选择。
#[tauri::command]
pub async fn list_folders(path: String) -> Result<Vec<Folder>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut out = Vec::new();
        collect_folders(Path::new(&path), 0, &mut out);
        out
    })
    .await
    .map_err(|e| e.to_string())
}

fn collect_folders(dir: &Path, depth: usize, out: &mut Vec<Folder>) {
    if depth > 16 {
        return;
    }
    let Ok(items) = fs::read_dir(dir) else { return };
    let mut dirs: Vec<_> = items
        .flatten()
        .filter(|i| i.file_type().is_ok_and(|t| t.is_dir()))
        .map(|i| (i.file_name().to_string_lossy().into_owned(), i.path()))
        .filter(|(name, _)| !hidden(name))
        .collect();
    dirs.sort_by_key(|(name, _)| name.to_lowercase());
    for (name, path) in dirs {
        out.push(Folder {
            name,
            path: path.to_string_lossy().into_owned(),
            depth,
        });
        collect_folders(&path, depth + 1, out);
    }
}

/// 调试时放一个示例笔记本，内容来自 mobile/samples。已存在就不动它。
#[cfg(debug_assertions)]
fn seed_samples(root: &Path) {
    let from = Path::new(env!("CARGO_MANIFEST_DIR")).join("../samples");
    let to = root.join("示例笔记本");
    if from.is_dir() && !to.exists() {
        let _ = copy_dir(&from, &to);
    }
}

#[cfg(debug_assertions)]
fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for item in fs::read_dir(from)? {
        let item = item?;
        let dest = to.join(item.file_name());
        if item.file_type()?.is_dir() {
            copy_dir(&item.path(), &dest)?;
        } else {
            fs::copy(item.path(), dest)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_a_directory_and_hides_internal_files() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("工作/会议")).unwrap();
        fs::create_dir(dir.path().join(".git")).unwrap();
        fs::write(dir.path().join("工作/会议/周会.md"), "").unwrap();
        fs::write(dir.path().join("工作/图.png"), "").unwrap();
        fs::write(dir.path().join("工作/.DS_Store"), "").unwrap();
        fs::write(dir.path().join("待办.md"), "- [ ] 一\n- [x] 二\n  - [ ] 三\n").unwrap();
        let mut rows: Vec<_> = read_entries(dir.path())
            .unwrap()
            .into_iter()
            .map(|e| (e.name, e.is_dir, e.items, e.todos))
            .collect();
        rows.sort();
        assert_eq!(
            rows,
            [("工作".into(), true, 2, 0), ("待办.md".into(), false, 0, 2)]
        );
    }

    #[test]
    fn overview_has_the_latest_notes_and_all_tags() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("工作")).unwrap();
        fs::create_dir(dir.path().join(".ideanote")).unwrap();
        fs::write(dir.path().join(".ideanote/内部.md"), "`#不该出现`").unwrap();
        for i in 0..6 {
            let path = dir.path().join(format!("工作/{i}.md"));
            fs::write(&path, "`#工作`\n\n`#工作` 又一次\n").unwrap();
            let time = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1000 + i);
            fs::File::options().write(true).open(&path).unwrap().set_modified(time).unwrap();
        }
        fs::write(dir.path().join("新.md"), "# 新\n\n`#工作` `#待处理`\n\n- [ ] 一件事\n\n正文。\n").unwrap();
        let o = overview(dir.path(), &HashMap::new());
        assert_eq!(o.recent.len(), RECENT_NOTES);
        assert!(o.recent[0].path.ends_with("新.md") && o.recent[1].path.ends_with("5.md"));
        assert_eq!((o.recent[0].line.as_str(), o.recent[0].todos), ("正文。", 1));
        let tag = |name: &str, count| Tag { name: name.into(), count };
        assert_eq!(o.tags, [tag("#工作", 7), tag("#待处理", 1)]);
    }

    #[test]
    fn opening_a_note_makes_it_recent_too() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("工作")).unwrap();
        for (name, secs) in [("工作/旧.md", 1000), ("中.md", 2000), ("新.md", 3000)] {
            let path = dir.path().join(name);
            fs::write(&path, "正文\n").unwrap();
            let time = std::time::UNIX_EPOCH + std::time::Duration::from_secs(secs);
            fs::File::options().write(true).open(&path).unwrap().set_modified(time).unwrap();
        }
        // 打开得早、之后又改过的，按修改时间；已经不在的笔记不出现。
        let opened = [("工作/旧.md", 4_000_000), ("中.md", 1_500_000), ("没了.md", 9_000_000)];
        let opened = opened.map(|(name, at)| (name.to_string(), at)).into();
        let recent = overview(dir.path(), &opened).recent;
        let order: Vec<_> = recent.iter().map(|r| (r.path.rsplit('/').next().unwrap(), r.at)).collect();
        assert_eq!(order, [("旧.md", 4_000_000), ("新.md", 3_000_000), ("中.md", 2_000_000)]);
    }

    #[test]
    fn code_is_not_a_tag_and_the_first_line_skips_other_blocks() {
        let text = "---\ntitle: 甲\n---\n# 甲\n```sh\n`#代码`\n```\n`# 标题` `##` `#include <a>`\n| 表 |\n- 列表\n";
        assert!(tags_in(text).is_empty());
        assert_eq!(first_line("---\ntitle: 甲\n---\n# 甲\n| 表 |\n- 列表\n"), "- 列表");
        assert_eq!(first_line("$$\nE = m\n$$\n$$a$$\n$x$ 是未知数\n"), "$x$ 是未知数");
        assert_eq!(first_line("# 甲\n\n| 物品 | 价格 |\n| --- | --- |\n"), "| 物品 | 价格 |");
        assert_eq!(first_line("# 甲\n\n## 乙\n"), "## 乙");
        assert_eq!(first_line("> [!NOTE]\n>\n> 提示\n"), "> 提示");
        assert_eq!(first_line("# 只有标题\n"), "# 只有标题");
        assert_eq!(first_line("```js\n1\n```\n"), "");
    }

    #[test]
    fn examples_inside_code_fences_do_not_count() {
        let text = "````md\n```secret\n- [ ] 示例\n```\n````\n- [ ] 真的\n";
        assert_eq!(inspect(text), (1, false));
        assert_eq!(inspect("```secret id=a\nxx\n```\n"), (0, true));
    }

    #[test]
    fn removing_a_book_leaves_everything_else_alone() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("notebooks");
        for note in ["甲/工作/一.md", "乙/二.md", "../外面/三.md"] {
            let path = root.join(note);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, "内容").unwrap();
        }
        let link = |name: &str, user: &str| {
            let repo = git2::Repository::init(root.join(name)).unwrap();
            repo.remote("origin", "https://git.example.com/me/x.git").unwrap();
            repo.config().unwrap().set_str("ideanote.username", user).unwrap();
        };
        link("甲", "books-test");
        link("乙", "books-test");
        let token = "books-test@git.example.com";
        crate::tokens::save(token, "t").unwrap();

        for bad in ["", ".", "..", "../外面", "甲/工作", "没有这个"] {
            assert!(remove(&root, bad).is_err(), "{bad}");
        }
        remove(&root, "甲").unwrap();
        let names = || all(&root).unwrap().into_iter().map(|b| b.name).collect::<Vec<_>>();
        assert_eq!(names(), ["乙"]);
        // 隐藏的临时目录也删干净了。
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        // 乙还在用同一个令牌。
        assert!(crate::tokens::load(token).unwrap().is_some());
        remove(&root, "乙").unwrap();
        assert!(names().is_empty() && crate::tokens::load(token).unwrap().is_none());
        assert_eq!(fs::read_to_string(dir.path().join("外面/三.md")).unwrap(), "内容");
    }

    #[test]
    fn renaming_moves_the_whole_notebook_and_never_overwrites_another() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("Notes/工作")).unwrap();
        fs::write(root.join("Notes/工作/一.md"), "内容").unwrap();
        fs::create_dir(root.join("乙")).unwrap();
        for bad in ["", "../外面", "a/b", ".git", "乙"] {
            assert!(rename(root, "Notes", bad).is_err(), "{bad}");
        }
        assert!(rename(root, "没有这个", "丙").is_err());
        // 只改大小写也可以。
        assert_eq!(rename(root, "Notes", " notes ").unwrap().name, "notes");
        assert_eq!(rename(root, "notes", "新名字").unwrap().name, "新名字");
        assert_eq!(fs::read_to_string(root.join("新名字/工作/一.md")).unwrap(), "内容");
        assert_eq!(all(root).unwrap().len(), 2);
    }

    #[test]
    fn a_removal_cut_short_is_finished_later() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join(".removing-abc/book")).unwrap();
        fs::write(dir.path().join(".removing-abc/book/一.md"), "").unwrap();
        fs::create_dir(dir.path().join("甲")).unwrap();
        assert_eq!(all(dir.path()).unwrap().len(), 1);
        sweep(dir.path());
        assert!(dir.path().join("甲").exists() && !dir.path().join(".removing-abc").exists());
    }

    #[test]
    fn names_cannot_escape_the_notebook_directory() {
        for bad in ["", "  ", "../a", "a/b", "a\\b", ".git"] {
            assert!(clean_name(bad).is_err(), "{bad}");
        }
        assert_eq!(clean_name(" 工作笔记 ").unwrap(), "工作笔记");
    }
}
