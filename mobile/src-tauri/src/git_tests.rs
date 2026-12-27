// 用系统的 git 扮演电脑版，和手机这边轮流改同一个仓库。
use super::*;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::process::{Command, Stdio};

fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args(["-c", "user.name=PC", "-c", "user.email=pc@local", "-c", "init.defaultBranch=main", "-c", "core.quotepath=off"])
        .args(args)
        .current_dir(dir)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .output()
        .unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8(out.stdout).unwrap()
}

/// 一个远端仓库，加上电脑和手机各自的一份。
struct World {
    _temp: tempfile::TempDir,
    remote: PathBuf,
    pc: PathBuf,
    phone: PathBuf,
}

impl World {
    fn new(files: &[(&str, &str)]) -> Self {
        // 手机上没有全局的 Git 设置，测试时也不读电脑上的，免得用了电脑上的名字。
        static ALONE: std::sync::Once = std::sync::Once::new();
        ALONE.call_once(|| {
            for level in [git2::ConfigLevel::Global, git2::ConfigLevel::XDG, git2::ConfigLevel::System] {
                unsafe { git2::opts::set_search_path(level, "") }.unwrap();
            }
        });
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let (remote, pc) = (root.join("笔记.git"), root.join("pc"));
        git(&root, &["init", "-q", "--bare", remote.to_str().unwrap()]);
        git(&root, &["clone", "-q", remote.to_str().unwrap(), "pc"]);
        for (name, body) in files {
            write(&pc, name, body);
        }
        let world = World { _temp: temp, remote, pc, phone: PathBuf::new() };
        world.pc_sync();
        let books = root.join("notebooks");
        fs::create_dir(&books).unwrap();
        let phone = clone(&books, &world.address(), &|_| {}).unwrap();
        World { phone, ..world }
    }
    fn address(&self) -> Address {
        Address { url: self.remote.to_str().unwrap().into(), login: None }
    }
    /// 和电脑版相同：提交、拉取（冲突时标记留在文件里一起提交）、推送。
    fn pc_sync(&self) {
        git(&self.pc, &["add", "-A"]);
        git(&self.pc, &["commit", "-q", "--allow-empty", "-m", "sync: pc"]);
        if !git(&self.pc, &["ls-remote", "origin"]).is_empty() {
            git(&self.pc, &["pull", "-q", "--no-rebase", "--no-edit"]);
        }
        git(&self.pc, &["push", "-q", "-u", "origin", "HEAD"]);
    }
    fn repo(&self) -> Repository {
        opened(&self.phone).unwrap()
    }
    fn pull(&self) -> Merged {
        let repo = self.repo();
        fetch(&repo, Some("main"), &None, &|_| {}).unwrap();
        merge(&repo, "sync: phone", None).unwrap()
    }
    fn sync(&self) -> (Merged, Pushed) {
        (self.pull(), push(&self.repo(), &None).unwrap())
    }
}

fn write(dir: &Path, name: &str, body: impl AsRef<[u8]>) {
    let path = dir.join(name);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, body).unwrap();
}
fn read(dir: &Path, name: &str) -> String {
    fs::read_to_string(dir.join(name)).unwrap()
}

#[test]
fn clone_then_edits_go_both_ways() {
    let w = World::new(&[("README.md", "# 笔记\n"), ("工作/会议.md", "一\n")]);
    assert!(w.phone.ends_with("notebooks/笔记"));
    assert_eq!(read(&w.phone, "工作/会议.md"), "一\n");
    assert_eq!(w.sync(), (Merged::Same, Pushed::Done));

    // 手机：改、新建、删除。
    write(&w.phone, "工作/会议.md", "一\n二\n");
    write(&w.phone, "随手记.md", "新的\n");
    write(&w.phone, ".ideanote-save-abc", "临时");
    fs::remove_file(w.phone.join("README.md")).unwrap();
    let s = status(&w.phone).unwrap();
    let row = |path: &str, added, removed, gone| Change { path: path.into(), added, removed, gone, conflict: false };
    let mut changes = s.changes;
    changes.sort_by(|a, b| a.path.cmp(&b.path));
    assert_eq!(changes, [row("README.md", 0, 1, true), row("工作/会议.md", 1, 0, false), row("随手记.md", 1, 0, false)]);
    assert_eq!((s.total, s.conflicts), (3, 0));

    assert_eq!(w.sync(), (Merged::Same, Pushed::Done));
    assert!(status(&w.phone).unwrap().changes.is_empty());
    w.pc_sync();
    assert_eq!((read(&w.pc, "工作/会议.md"), read(&w.pc, "随手记.md")), ("一\n二\n".into(), "新的\n".into()));
    assert!(!w.pc.join("README.md").exists() && !w.pc.join(".ideanote-save-abc").exists());
    assert_eq!(git(&w.pc, &["log", "-1", "--format=%an <%ae> %s", "--author=Idea Note"]).trim(), "Idea Note <idea-note@local> sync: phone");

    // 电脑改，手机只拉取：直接前进，不产生多余的合并提交。
    write(&w.pc, "工作/会议.md", "一\n二\n三\n");
    w.pc_sync();
    assert_eq!(w.sync(), (Merged::Updated, Pushed::Done));
    assert_eq!(read(&w.phone, "工作/会议.md"), "一\n二\n三\n");
    assert_eq!(head_commit(&w.repo()).unwrap().id().to_string(), git(&w.pc, &["rev-parse", "HEAD"]).trim());
}

#[test]
fn edits_in_different_places_merge_by_themselves() {
    let w = World::new(&[("a.md", "头\n1\n2\n3\n4\n尾\n"), ("b.md", "b\n")]);
    write(&w.pc, "a.md", "电脑头\n1\n2\n3\n4\n尾\n");
    write(&w.pc, "b.md", "电脑的 b\n");
    w.pc_sync();
    write(&w.phone, "a.md", "头\n1\n2\n3\n4\n手机尾\n");
    write(&w.phone, "c.md", "c\n");
    assert_eq!(w.sync(), (Merged::Updated, Pushed::Done));
    assert_eq!(read(&w.phone, "a.md"), "电脑头\n1\n2\n3\n4\n手机尾\n");
    w.pc_sync();
    for name in ["a.md", "b.md", "c.md"] {
        assert_eq!(read(&w.pc, name), read(&w.phone, name));
    }
}

#[test]
fn a_conflict_stays_on_the_phone_until_it_is_settled() {
    let w = World::new(&[("a.md", "头\n旧\n尾\n")]);
    write(&w.pc, "a.md", "头\n电脑\n尾\n");
    w.pc_sync();
    write(&w.phone, "a.md", "头\n手机\n尾\n");
    let before = git(&w.remote, &["rev-parse", "main"]);
    assert_eq!(w.sync(), (Merged::Updated, Pushed::Unresolved));
    assert_eq!(read(&w.phone, "a.md"), "头\n<<<<<<< 本机\n手机\n=======\n电脑\n>>>>>>> 远端\n尾\n");
    assert_eq!(git(&w.remote, &["rev-parse", "main"]), before);
    let s = status(&w.phone).unwrap();
    assert_eq!((s.conflicts, s.changes[0].conflict), (1, true));

    // 没选完时电脑又改了，手机上的标记不能再套一层；改名也不能混过去。
    write(&w.pc, "a.md", "头\n电脑 2\n尾\n");
    w.pc_sync();
    fs::rename(w.phone.join("a.md"), w.phone.join("改名.md")).unwrap();
    assert_eq!(w.sync(), (Merged::Unresolved, Pushed::Unresolved));
    fs::rename(w.phone.join("改名.md"), w.phone.join("a.md")).unwrap();

    // 选了手机的，但电脑后来又改过同一处，仍要再选一次。
    write(&w.phone, "a.md", "头\n手机\n尾\n");
    assert_eq!(w.sync(), (Merged::Updated, Pushed::Unresolved));
    write(&w.phone, "a.md", "头\n手机\n电脑 2\n尾\n");
    assert_eq!(w.sync(), (Merged::Same, Pushed::Done));
    w.pc_sync();
    assert_eq!(read(&w.pc, "a.md"), "头\n手机\n电脑 2\n尾\n");
}

#[test]
fn nothing_is_lost_when_one_side_deletes_or_files_cannot_be_merged() {
    let w = World::new(&[
        ("手机删.md", "1\n"), ("电脑删.md", "1\n"), ("两边删.md", "1\n"),
        ("图.png", "\0旧"), (".ideanote/vault.json", "{\"v\":0}"),
    ]);
    write(&w.pc, "手机删.md", "1\n电脑加的\n");
    fs::remove_file(w.pc.join("电脑删.md")).unwrap();
    fs::remove_file(w.pc.join("两边删.md")).unwrap();
    write(&w.pc, "图.png", b"\0pc");
    write(&w.pc, "同名.md", "电脑新建\n");
    write(&w.pc, ".ideanote/vault.json", "{\"v\":\"pc\"}");
    write(&w.pc, "甲/乙.md", "文件夹\n");
    w.pc_sync();
    fs::remove_file(w.phone.join("手机删.md")).unwrap();
    write(&w.phone, "电脑删.md", "1\n手机加的\n");
    fs::remove_file(w.phone.join("两边删.md")).unwrap();
    write(&w.phone, "图.png", b"\0phone");
    write(&w.phone, "同名.md", "手机新建\n");
    write(&w.phone, ".ideanote/vault.json", "{\"v\":\"phone\"}");
    write(&w.phone, "甲", "文件\n");
    assert_eq!(w.sync(), (Merged::Updated, Pushed::Unresolved));

    assert_eq!(read(&w.phone, "手机删.md"), "1\n电脑加的\n");
    assert_eq!(read(&w.phone, "电脑删.md"), "1\n手机加的\n");
    assert!(!w.phone.join("两边删.md").exists());
    assert_eq!((read(&w.phone, "图.png"), read(&w.phone, "图（远端）.png")), ("\0phone".into(), "\0pc".into()));
    assert_eq!(read(&w.phone, ".ideanote/vault.json"), "{\"v\":\"pc\"}");
    assert_eq!(read(&w.phone, ".ideanote/vault（本机）.json"), "{\"v\":\"phone\"}");
    assert_eq!(read(&w.phone, "甲/乙.md"), "文件夹\n");
    let saved = fs::read_dir(&w.phone).unwrap().flatten().any(|e| e.path().is_file() && fs::read(e.path()).unwrap() == "文件\n".as_bytes());
    assert!(saved, "和文件夹重名的文件也要留下");
    assert_eq!(read(&w.phone, "同名.md"), "<<<<<<< 本机\n手机新建\n=======\n电脑新建\n>>>>>>> 远端\n");
}

#[test]
fn a_note_being_edited_is_not_replaced() {
    let w = World::new(&[("a.md", "1\n"), ("b.md", "1\n")]);
    write(&w.pc, "a.md", "电脑\n");
    w.pc_sync();
    let repo = w.repo();
    fetch(&repo, Some("main"), &None, &|_| {}).unwrap();
    assert_eq!(merge(&repo, "m", Some(Path::new("a.md"))).unwrap(), Merged::Deferred);
    assert_eq!(read(&w.phone, "a.md"), "1\n");
    // 正在编辑别的笔记时照常合并。
    assert_eq!(merge(&repo, "m", Some(Path::new("b.md"))).unwrap(), Merged::Updated);
    assert_eq!(read(&w.phone, "a.md"), "电脑\n");
}

#[test]
fn being_killed_halfway_does_not_undo_the_other_side() {
    let w = World::new(&[("a.md", "1\n"), ("b.md", "1\n"), ("c.md", "1\n")]);
    for name in ["a.md", "b.md", "c.md"] {
        write(&w.pc, name, "电脑\n");
    }
    w.pc_sync();
    let repo = w.repo();
    fetch(&repo, Some("main"), &None, &|_| {}).unwrap();
    // 只写完 a 就被系统结束，还留下了索引的锁；重开后用户又改了 b。
    fs::write(repo.path().join(APPLYING), upstream_commit(&repo).unwrap().id().to_string()).unwrap();
    fs::write(repo.path().join("index.lock"), "").unwrap();
    write(&w.phone, "a.md", "电脑\n");
    write(&w.phone, "b.md", "手机后来改的\n");
    assert_eq!(locked(&w.phone, || w.sync()), (Merged::Same, Pushed::Done));
    w.pc_sync();
    assert_eq!((read(&w.pc, "a.md"), read(&w.pc, "c.md")), ("电脑\n".into(), "电脑\n".into()));
    assert_eq!(read(&w.pc, "b.md"), "手机后来改的\n");
    assert!(!repo.path().join(APPLYING).exists());
}

#[test]
fn pushing_after_someone_else_asks_for_another_pull() {
    let w = World::new(&[("a.md", "1\n")]);
    write(&w.phone, "b.md", "手机\n");
    assert_eq!(w.pull(), Merged::Same);
    write(&w.pc, "c.md", "电脑\n");
    w.pc_sync();
    assert_eq!(push(&w.repo(), &None).unwrap(), Pushed::Rejected);
    assert_eq!(w.sync(), (Merged::Updated, Pushed::Done));
    w.pc_sync();
    assert_eq!(read(&w.pc, "b.md"), "手机\n");
}

#[test]
fn attaching_a_local_notebook_keeps_both_sides() {
    let w = World::new(&[("README.md", "远端\n")]);
    git(&w.pc, &["checkout", "-q", "-b", "notes"]);
    git(&w.pc, &["push", "-q", "-u", "origin", "notes"]);
    git(&w.remote, &["symbolic-ref", "HEAD", "refs/heads/notes"]);
    let local = w.phone.with_file_name("本地");
    write(&local, "本地.md", "手机\n");

    // 地址不对时不留下痕迹。
    let bad = Address { url: w.remote.with_file_name("没有.git").to_str().unwrap().into(), login: None };
    assert!(attach(&local, &bad).is_err());
    assert_eq!(status(&local).unwrap().remote, None);

    attach(&local, &w.address()).unwrap();
    let repo = opened(&local).unwrap();
    assert_eq!(merge(&repo, "m", None).unwrap(), Merged::Updated);
    assert_eq!(push(&repo, &None).unwrap(), Pushed::Done);
    assert_eq!(branch_ref(&repo).unwrap(), "refs/heads/notes");
    assert_eq!((read(&local, "README.md"), read(&local, "本地.md")), ("远端\n".into(), "手机\n".into()));
    git(&w.pc, &["pull", "-q"]);
    assert_eq!(read(&w.pc, "本地.md"), "手机\n");
}

#[test]
fn an_empty_remote_can_be_cloned_or_attached() {
    let temp = tempfile::tempdir().unwrap();
    let remote = temp.path().join("空.git");
    git(temp.path(), &["init", "-q", "--bare", remote.to_str().unwrap()]);
    let address = Address { url: remote.to_str().unwrap().into(), login: None };
    let dir = clone(temp.path(), &address, &|_| {}).unwrap();
    let repo = opened(&dir).unwrap();
    assert_eq!(merge(&repo, "m", None).unwrap(), Merged::Same);
    assert_eq!(push(&repo, &None).unwrap(), Pushed::Done);
    write(&dir, "a.md", "1\n");
    assert_eq!(merge(&repo, "m", None).unwrap(), Merged::Same);
    assert_eq!(push(&repo, &None).unwrap(), Pushed::Done);
    assert_eq!(git(&remote, &["show", "main:a.md"]), "1\n");
}

#[test]
fn addresses_are_checked_and_tokens_are_taken_out() {
    let a = address(" https://me:tok@Git.example.com/me/notes.git/ ", "", "").unwrap();
    let login = a.login.unwrap();
    assert_eq!((a.url.as_str(), login.username.as_str(), login.token.as_str()), ("https://Git.example.com/me/notes.git", "me", "tok"));
    assert!(address("https://a.com/me/n", "", "").unwrap().login.is_none());
    assert!(address("http://127.0.0.1:80/n", "", "").is_ok());
    for bad in ["", "a.com/x", "http://a.com/x", "http://localhost.a.com/x", "http://localhost@a.com/x", "ssh://a.com/x", "https://a.com", "https:///x"] {
        assert!(address(bad, "u", "t").is_err(), "{bad}");
    }
    assert!(address("https://a.com/x", "", "t").is_err());
    assert!(same_repo("https://A.com/me/n.git", "https://a.com/me/N"));
}

#[test]
fn a_heading_underline_is_not_taken_for_a_marker() {
    let w = World::new(&[("a.md", "旧\n")]);
    write(&w.pc, "a.md", "电脑\n=======\n");
    w.pc_sync();
    write(&w.phone, "a.md", "手机\n=======\n");
    assert_eq!(w.sync(), (Merged::Updated, Pushed::Unresolved));
    assert_eq!(read(&w.phone, "a.md"), "<<<<<<<< 本机\n手机\n========\n电脑\n>>>>>>>> 远端\n=======\n");
}

// 下面两项需要联网：cargo test --lib real_ -- --ignored

#[test]
#[ignore]
fn real_https_with_bundled_certificates() {
    let temp = tempfile::tempdir().unwrap();
    for (url, file) in [("https://github.com/octocat/Hello-World.git", "README"), ("https://gitee.com/oschina/git-osc.git", "README.md")] {
        let dir = clone(temp.path(), &address(url, "", "").unwrap(), &|_| {}).unwrap();
        assert!(dir.join(file).exists());
    }
}

#[test]
#[ignore]
fn real_server_with_a_bad_certificate_is_refused() {
    let temp = tempfile::tempdir().unwrap();
    let bad = Address { url: "https://expired.badssl.com/x.git".into(), login: None };
    let e = clone(temp.path(), &bad, &|_| {}).unwrap_err();
    assert!(e.contains("证书"), "{e}");
}

/* 真正走一遍 HTTP：git http-backend 加上用户名和令牌。 */

fn serve(root: PathBuf) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let root = root.clone();
            std::thread::spawn(move || answer(stream, &root));
        }
    });
    format!("http://127.0.0.1:{port}")
}

fn answer(mut stream: std::net::TcpStream, root: &Path) {
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    let (mut first, mut headers) = (String::new(), HashMap::new());
    reader.read_line(&mut first).unwrap();
    loop {
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        let Some((k, v)) = line.trim().split_once(": ") else { break };
        headers.insert(k.to_lowercase(), v.to_string());
    }
    let mut parts = first.split(' ');
    let (method, target) = (parts.next().unwrap(), parts.next().unwrap());
    let get = |k: &str| headers.get(k).cloned().unwrap_or_default();
    let mut reply = |head: &str, body: &[u8]| {
        write!(stream, "HTTP/1.1 {head}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len()).unwrap();
        stream.write_all(body).unwrap();
    };
    // “me:secret”
    if get("authorization") != "Basic bWU6c2VjcmV0" {
        return reply("401 Unauthorized", b"");
    }
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    if let Some(rest) = path.strip_prefix("/old.git/") {
        return reply(&format!("301 Moved\r\nLocation: /notes.git/{rest}?{query}"), b"");
    }
    if path.starts_with("/page/") {
        return reply("200 OK\r\nContent-Type: text/html", b"<html>");
    }
    let mut body = vec![0; get("content-length").parse().unwrap_or(0)];
    reader.read_exact(&mut body).unwrap();
    let mut cgi = Command::new("git")
        .arg("http-backend")
        .env("GIT_PROJECT_ROOT", root)
        .env("GIT_HTTP_EXPORT_ALL", "1")
        .env("REMOTE_USER", "me")
        .env("REQUEST_METHOD", method)
        .env("PATH_INFO", path)
        .env("QUERY_STRING", query)
        .env("CONTENT_TYPE", get("content-type"))
        .env("CONTENT_LENGTH", body.len().to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = cgi.stdin.take().unwrap();
    let feeder = std::thread::spawn(move || drop(stdin.write_all(&body)));
    let out = cgi.wait_with_output().unwrap().stdout;
    feeder.join().unwrap();
    let cut = out.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
    let head = String::from_utf8_lossy(&out[..cut]).into_owned();
    let status = head.lines().find_map(|l| l.strip_prefix("Status: ")).unwrap_or("200 OK").to_string();
    reply(&format!("{status}\r\n{head}"), &out[cut + 4..]);
}

#[test]
fn clone_and_push_over_http_with_a_token() {
    let temp = tempfile::tempdir().unwrap();
    let remote = temp.path().join("notes.git");
    git(temp.path(), &["init", "-q", "--bare", "notes.git"]);
    git(&remote, &["config", "http.receivepack", "true"]);
    git(temp.path(), &["clone", "-q", "notes.git", "pc"]);
    let pc = temp.path().join("pc");
    // 比内存缓冲大，并且压不小的内容。
    let mut seed = 1u32;
    let big: Vec<u8> = (0..6_000_000).map(|_| { seed = seed.wrapping_mul(1664525).wrapping_add(1013904223); (seed >> 24) as u8 }).collect();
    write(&pc, "大图.png", &big);
    write(&pc, "a.md", "电脑\n");
    git(&pc, &["add", "-A"]);
    git(&pc, &["commit", "-qm", "1"]);
    git(&pc, &["push", "-q", "origin", "HEAD:main"]);

    let server = serve(temp.path().to_path_buf());
    let books = temp.path().join("notebooks");
    fs::create_dir(&books).unwrap();
    let ask = |name: &str, token: &str| address(&format!("{server}/{name}"), if token.is_empty() { "" } else { "me" }, token).unwrap();
    let error = |name: &str, token: &str| clone(&books, &ask(name, token), &|_| {}).unwrap_err();
    assert!(error("notes.git", "").contains("需要用户名和访问令牌"));
    assert!(error("notes.git", "wrong").contains("令牌不对"));
    assert!(error("nothing.git", "secret").contains("找不到这个仓库"));
    assert!(error("page/x.git", "secret").contains("不是 Git 仓库"));
    let dead = Address { url: "http://127.0.0.1:9/x.git".into(), login: None };
    assert!(clone(&books, &dead, &|_| {}).unwrap_err().contains("连不上"));
    assert_eq!(fs::read_dir(&books).unwrap().count(), 0, "失败的克隆不留下东西");

    let seen = std::cell::Cell::new(0);
    // 仓库改过名：服务器跳转到新地址，后面的请求也要跟过去。
    let dir = clone(&books, &ask("old.git", "secret"), &|p| seen.set(seen.get().max(p.received))).unwrap();
    assert!(seen.get() >= 4);
    assert_eq!(fs::read(dir.join("大图.png")).unwrap(), big);
    assert!(!fs::read_to_string(dir.join(".git/config")).unwrap().contains("secret"));

    let repo = opened(&dir).unwrap();
    let login = ask("notes.git", "secret").login;
    let other: Vec<u8> = big.iter().rev().copied().collect();
    write(&dir, "手机图.png", &other);
    commit(&repo, "sync: phone").unwrap();
    assert_eq!(push(&repo, &login).unwrap(), Pushed::Done);
    git(&pc, &["pull", "-q", "origin", "main"]);
    assert_eq!(fs::read(pc.join("手机图.png")).unwrap(), other);
}

/// 用平台账号的笔记本不记用户名；改成手填令牌后，也不再用平台账号。
#[test]
fn account_and_typed_token_replace_each_other() {
    let temp = tempfile::tempdir().unwrap();
    let repo = init(temp.path()).unwrap();
    let url = "https://github.com/me/notes.git";
    let with = |username: &str, platform| Address {
        url: url.into(),
        login: Some(Login { username: username.into(), token: "t".into(), platform }),
    };
    set_origin(&repo, &with("me", None)).unwrap();
    assert_eq!((setting(&repo, USERNAME).as_deref(), platform_of(&repo)), (Some("me"), None));
    for platform in Platform::ALL {
        set_origin(&repo, &with("x-access-token", Some(platform))).unwrap();
        assert_eq!((setting(&repo, USERNAME), platform_of(&repo)), (None, Some(platform)));
    }
    set_origin(&repo, &with("me", None)).unwrap();
    assert_eq!((setting(&repo, USERNAME).as_deref(), platform_of(&repo)), (Some("me"), None));
}
