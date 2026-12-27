// 用本机的小服务器同时扮演 GitHub、Gitee 和登录服务。
use super::*;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicUsize, Ordering};

const APP: &str = "com.example.app";
static REFRESHED: AtomicUsize = AtomicUsize::new(0);
static ASKED: AtomicUsize = AtomicUsize::new(0);

/// 返回状态码和内容。令牌的名字决定服务器怎么回答。
fn answer(line: &str, auth: &str, body: Value) -> (u16, Value) {
    let path = line.split(' ').nth(1).unwrap();
    let verified = body["code_verifier"].as_str().is_some_and(|v| v.len() == 43);
    // Gitee 的仓库：名字可以是中文，没有 clone_url，权限叫 permission，也可能没有。
    let gitee = |name: &str, path: &str, day: &str, permission: Value| json!({
        "name": name, "full_name": format!("me/{path}"), "private": true, "html_url": format!("https://gitee.com/me/{path}.git"),
        "pushed_at": day, "permission": permission,
    });
    let repo = |i: usize, day: &str| json!({
        "name": format!("r{i}"), "full_name": format!("me/r{i}"), "private": i % 2 == 0, "html_url": format!("https://github.com/me/r{i}"),
        "clone_url": format!("https://github.com/me/r{i}.git"), "pushed_at": day, "permissions": { "push": i != 1 },
    });
    match path.split('?').next().unwrap() {
        // 设备授权直接问 GitHub，用表单，不能带应用密钥。
        "/login/device/code" => {
            assert_eq!(body, json!({ "client_id": "id" }));
            (200, json!({ "device_code": "d-ok", "user_code": "WDJB-MJHT", "verification_uri": "https://github.com/login/device", "expires_in": 900, "interval": 5 }))
        }
        "/login/oauth/access_token" => {
            assert_eq!((&body["client_id"], &body["client_secret"]), (&json!("id"), &Value::Null));
            match body["grant_type"].as_str().unwrap() {
                "refresh_token" => match body["refresh_token"].as_str().unwrap() {
                    "ghr" => (200, json!({ "access_token": "ghu2", "expires_in": 28800, "refresh_token": "ghr2" })),
                    "ghr-down" => (503, json!({})),
                    "ghr-odd" => (200, json!({ "error": "incorrect_client_credentials" })),
                    _ => (200, json!({ "error": "bad_refresh_token" })),
                },
                "urn:ietf:params:oauth:grant-type:device_code" => match (body["device_code"].as_str().unwrap(), ASKED.fetch_add(1, Ordering::SeqCst)) {
                    ("d-ok", 0) => (200, json!({ "error": "authorization_pending" })),
                    ("d-ok", 1) => (200, json!({ "error": "slow_down", "interval": 10 })),
                    ("d-ok", 2) => (502, json!({})),
                    ("d-ok", _) => (200, json!({ "access_token": "ghu", "expires_in": 28800, "refresh_token": "ghr", "token_type": "bearer", "scope": "" })),
                    (code, _) => (200, json!({ "error": code })),
                },
                other => panic!("没想到的类型：{other}"),
            }
        }
        "/github/token" if body["code"] == "good" && body["redirect_uri"] == "com.example.app://login/github" && verified =>
            (200, json!({ "access_token": "first", "expires_in": 28800, "refresh_token": "r-first" })),
        "/gitee/token" if body["code"] == "good" && verified && body["redirect_uri"].as_str().is_some_and(|u| u.ends_with("/gitee/callback")) =>
            (200, json!({ "access_token": "first", "expires_in": 86400, "refresh_token": "r-first" })),
        "/gitee/refresh" => (200, json!({ "access_token": "same-refresh", "expires_in": 86400 })),
        "/v5/user" if auth == "Bearer revoked" => (401, json!({ "message": "401 Unauthorized: Access token does not exist" })),
        "/v5/user" => (200, json!({ "login": "me", "name": "我" })),
        "/v5/user/repos" if body["name"] == "taken" => (400, json!({ "message": "已存在同地址仓库" })),
        "/v5/user/repos" if body["name"] == "busy" => (403, json!({ "message": "403 Forbidden (Rate Limit Exceeded)" })),
        "/v5/user/repos" if body["name"].is_string() => (201, gitee("notes", "notes", "2026-01-01T00:00:00+08:00", Value::Null)),
        "/v5/user/repos" => (200, json!([
            gitee("旧笔记", "old", "2026-01-01T00:00:00+08:00", json!({ "pull": true, "push": false, "admin": false })),
            gitee("空仓库", "empty", "2025-01-01T00:00:00+08:00", Value::Null),
            gitee("新笔记", "new", "2026-05-01T00:00:00+08:00", json!({ "pull": true, "push": true, "admin": true })),
        ])),
        "/github/token" => (400, json!({ "error": "bad_verification_code" })),
        "/github/refresh" => match body["refresh_token"].as_str().unwrap() {
            "r-ok" => {
                std::thread::sleep(Duration::from_millis(50));
                (200, json!({ "access_token": format!("new{}", REFRESHED.fetch_add(1, Ordering::SeqCst)), "expires_in": 28800, "refresh_token": "r-used" }))
            }
            "r-down" => (502, json!({ "error": "incorrect_client_credentials" })),
            _ => (400, json!({ "error": "bad_refresh_token" })),
        },
        _ if auth == "Bearer revoked" => (401, json!({})),
        "/user" => (200, json!({ "login": "me" })),
        "/user/installations" if auth == "Bearer nothing" => (200, json!({ "total_count": 0, "installations": [] })),
        "/user/installations" => (200, json!({ "installations": [{ "id": 1 }, { "id": 2 }] })),
        "/user/installations/1/repositories" if path.ends_with("&page=1") =>
            (200, json!({ "repositories": (0..100).map(|i| repo(i, "2026-01-01T00:00:00Z")).collect::<Vec<_>>() })),
        "/user/installations/1/repositories" => (200, json!({ "repositories": [repo(100, "2026-03-01T00:00:00Z")] })),
        "/user/installations/2/repositories" => (200, json!({ "repositories": [repo(200, "2026-02-01T00:00:00Z")] })),
        "/user/repos" if body["name"] == "taken" => (422, json!({})),
        "/user/repos" if auth == "Bearer limited" => (403, json!({})),
        "/user/repos" => {
            assert_eq!(body["private"], true);
            (201, repo(7, "2026-01-01T00:00:00Z"))
        }
        other => panic!("没想到的请求：{other}"),
    }
}

/// 账号是全局的，测试一个个来。
fn world() -> MutexGuard<'static, ()> {
    static SERIAL: Mutex<()> = Mutex::new(());
    static SERVER: OnceLock<()> = OnceLock::new();
    let guard = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    SERVER.get_or_init(|| {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        std::env::set_var("IDEANOTE_LOGIN", json!({
            "service": base, "github": { "clientId": "id", "app": "idea-note", "api": base, "web": base },
            "gitee": { "clientId": "gid", "api": format!("{base}/v5") },
        }).to_string());
        std::thread::spawn(move || for stream in listener.incoming() {
            std::thread::spawn(move || {
                let mut stream = stream.unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let (mut first, mut auth, mut client, mut length) = (String::new(), String::new(), String::new(), 0);
                reader.read_line(&mut first).unwrap();
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    let Some((name, value)) = line.trim().split_once(": ") else { break };
                    match name.to_lowercase().as_str() {
                        "authorization" => auth = value.into(),
                        "user-agent" => client = value.into(),
                        "content-length" => length = value.parse().unwrap(),
                        _ => {}
                    }
                }
                let mut body = vec![0; length];
                reader.read_exact(&mut body).unwrap();
                // GitHub 的接口不让 git/ 开头的客户端访问，也不许不写。
                if client.is_empty() || client.starts_with("git/") {
                    return write!(stream, "HTTP/1.1 403 X\r\ncontent-length: 0\r\nconnection: close\r\n\r\n").unwrap();
                }
                let (status, reply) = answer(&first, &auth, serde_json::from_slice(&body).unwrap_or_else(|_| {
                    let form = Url::parse(&format!("x:?{}", String::from_utf8(body.clone()).unwrap())).unwrap();
                    form.query_pairs().map(|(k, v)| (k.into_owned(), json!(v))).collect()
                }));
                let reply = reply.to_string();
                write!(stream, "HTTP/1.1 {status} X\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{reply}", reply.len()).unwrap();
            });
        });
    });
    assert!(Platform::ALL.iter().all(|p| p.configured()));
    for key in ["github", "gitee", PENDING] {
        tokens::delete(key).unwrap();
    }
    guard
}

fn signed_in(access: &str, refresh: Option<&str>, left: i64) {
    let expires = Some((now() as i64 + left) as u64);
    save("github", &Account { login: "me".into(), access: access.into(), refresh: refresh.map(Into::into), expires, device: false }).unwrap();
}
fn saved(platform: Platform) -> Option<String> {
    load::<Account>(platform.key()).unwrap().map(|a| a.access)
}
fn token(spare: Duration) -> Result<String> {
    current(Github, spare).map(|a| a.access)
}
fn start(platform: Platform, age: u64) -> Pending {
    let pending = Pending { at: now() - age, ..Pending::new(platform) };
    save(PENDING, &pending).unwrap();
    pending
}
/// 从浏览器回来，带着这次登录的 state。
fn back(p: &Pending, rest: &str) -> Option<Result<String>> {
    finish(APP, &format!("{}?{rest}&state={}", link(APP, p.platform), p.state())).map(|(platform, result)| {
        assert_eq!(platform, p.platform);
        result
    })
}

#[test]
fn login_round_trip() {
    let _one = world();
    let pending = start(Github, 0);
    let url = Url::parse(&authorize_url(APP, &pending)).unwrap();
    let query: std::collections::HashMap<_, _> = url.query_pairs().collect();
    assert!(url.as_str().starts_with(&format!("{}/login/oauth/authorize?", Github.web())));
    assert_eq!((&*query["redirect_uri"], &*query["code_challenge_method"]), ("com.example.app://login/github", "S256"));
    assert_eq!(query["code_challenge"], URL_SAFE_NO_PAD.encode(Sha256::digest(&pending.verifier)));
    assert!(!url.as_str().contains(&pending.verifier));

    // 别的应用伪造的地址不处理，也不影响正在进行的登录。
    let state = pending.state();
    for other in ["other?code=good", "login/github?code=good", "login/github?code=good&state=x", &format!("login/gitee?code=good&state={state}")] {
        assert!(finish(APP, &format!("{APP}://{other}")).is_none());
    }
    assert_eq!(back(&pending, "code=good"), Some(Ok("me".into())));
    assert_eq!(saved(Github).as_deref(), Some("first"));
    assert!(back(&pending, "code=good").is_none(), "同一个地址只认一次");

    let error = |p: &Pending, rest: &str| back(p, rest).unwrap().unwrap_err();
    assert!(error(&start(Github, 0), "error=access_denied").contains("取消"));
    assert!(error(&start(Github, 0), "code=bad").contains("失效"));
    assert!(error(&start(Github, PENDING_FOR + 1), "code=good").contains("超时"));
    assert_eq!(saved(Github).as_deref(), Some("first"), "没登录成功时保留原来的账号");
}

#[test]
fn gitee_logs_in_through_the_service() {
    let _one = world();
    let pending = start(Gitee, 0);
    let url = Url::parse(&authorize_url(APP, &pending)).unwrap();
    let query: std::collections::HashMap<_, _> = url.query_pairs().collect();
    assert!(url.as_str().starts_with("https://gitee.com/oauth/authorize?"));
    assert_eq!(query["redirect_uri"], format!("{}/gitee/callback", service()));
    assert_eq!((&*query["response_type"], &*query["scope"]), ("code", "user_info projects"));
    assert_eq!(query["state"], URL_SAFE_NO_PAD.encode(Sha256::digest(&pending.verifier)));
    assert_eq!(back(&pending, "code=good"), Some(Ok("me".into())));
    assert_eq!((saved(Gitee).as_deref(), saved(Github)), (Some("first"), None), "两个平台的账号分开");
    assert!(back(&start(Gitee, 0), "error=access_denied").unwrap().unwrap_err().contains("Gitee"));

    // Git 用自己的用户名加令牌；快到期时续期，没给新的刷新令牌就留着旧的。
    let url = "https://gitee.com/me/notes.git";
    assert_eq!(git_login(Gitee, url, Duration::ZERO).unwrap(), ("me".into(), "first".into()));
    assert!(git_login(Gitee, "https://github.com/me/notes.git", Duration::ZERO).unwrap_err().contains("Gitee"));
    assert_eq!(git_login(Gitee, url, Duration::from_secs(100_000)).unwrap().1, "same-refresh");
    assert_eq!(load::<Account>("gitee").unwrap().unwrap().refresh.as_deref(), Some("r-first"));
}

#[test]
fn gitee_repositories() {
    let _one = world();
    let all = repos(Gitee, "t").unwrap().unwrap();
    let brief: Vec<_> = all.iter().map(|r| (r.name.as_str(), r.url.as_str(), r.writable)).collect();
    assert_eq!(brief, [
        ("新笔记", "https://gitee.com/me/new.git", true),
        ("旧笔记", "https://gitee.com/me/old.git", false),
        ("空仓库", "https://gitee.com/me/empty.git", true),
    ]);
    assert_eq!(create(Gitee, "t", "notes").unwrap().url, "https://gitee.com/me/notes.git");
    assert!(create(Gitee, "t", "taken").unwrap_err().contains("同名"));
    assert!(create(Gitee, "t", "busy").unwrap_err().contains("限制"));
}

/// 没有仓库权限时不能让用户退出登录，令牌真的失效时才退出。
#[test]
fn git_refusal_only_signs_out_when_the_token_is_dead() {
    let _one = world();
    for (platform, hint) in [(Github, "授权的仓库"), (Gitee, "没有这个仓库的权限")] {
        let put = |access: &str| save(platform.key(), &Account { login: "me".into(), access: access.into(), refresh: None, expires: None, device: false }).unwrap();
        put("fine");
        assert!(refused(platform, "fine").contains(hint));
        assert!(saved(platform).is_some());
        put("revoked");
        assert_eq!(refused(platform, "revoked"), platform.expired());
        assert!(saved(platform).is_none());
    }
}

#[test]
fn tokens_are_renewed_once_and_kept_when_the_service_is_down() {
    let _one = world();
    let minute = Duration::from_secs(60);
    assert_eq!(token(minute).unwrap_err(), Github.logged_out());

    signed_in("old", Some("r-ok"), 30);
    let before = REFRESHED.load(Ordering::SeqCst);
    let all: Vec<_> = (0..4).map(|_| std::thread::spawn(move || token(minute).unwrap())).collect();
    let all: Vec<_> = all.into_iter().map(|t| t.join().unwrap()).collect();
    assert!(all.iter().all(|t| *t == all[0] && t.starts_with("new")));
    assert_eq!(REFRESHED.load(Ordering::SeqCst), before + 1);

    signed_in("old", Some("r-down"), 30);
    assert_eq!(token(minute).unwrap(), "old");
    signed_in("old", Some("r-down"), -30);
    assert!(token(minute).unwrap_err().contains("登录服务"));
    assert!(saved(Github).is_some(), "服务出错不能让用户退出登录");
    signed_in("old", Some("r-expired"), -30);
    assert_eq!(token(minute).unwrap_err(), Github.expired());
    assert!(saved(Github).is_none());
}

#[test]
fn repositories_come_from_every_installation() {
    let _one = world();
    let all = repos(Github, "t").unwrap().unwrap();
    assert_eq!(all.len(), 102);
    assert_eq!((all[0].name.as_str(), all[1].name.as_str()), ("r100", "r200"));
    assert!(!all.iter().find(|r| r.name == "r1").unwrap().writable);
    assert!(repos(Github, "nothing").unwrap().is_none());

    assert_eq!(create(Github, "t", "notes").unwrap().url, "https://github.com/me/r7.git");
    assert!(create(Github, "t", "taken").unwrap_err().contains("同名"));
    assert!(create(Github, "limited", "notes").unwrap_err().contains("权限"));

    // 失效的是旧令牌时，不能把刚换好的新账号删掉。
    signed_in("fresh", None, 1000);
    assert_eq!(repos(Github, "revoked").unwrap_err(), Github.expired());
    assert_eq!(saved(Github).as_deref(), Some("fresh"));
    signed_in("revoked", None, 1000);
    assert_eq!(repos(Github, "revoked").unwrap_err(), Github.expired());
    assert!(saved(Github).is_none());
}

#[test]
fn tokens_only_go_to_their_own_platform() {
    let _one = world();
    for (platform, own, other) in [(Github, Github.web(), Gitee.web()), (Gitee, Gitee.web(), Github.web())] {
        assert!(platform.owns(&format!("{own}/me/notes.git")));
        for base in [other, &format!("{own}.evil.com"), &own.replacen("http", "ftp", 1)] {
            assert!(!platform.owns(&format!("{base}/me/notes")));
        }
        assert_eq!(Platform::from_key(platform.key()), Some(platform));
        assert_eq!(json!(platform), platform.key());
    }
}

fn start_device(code: &str, expires_in: u64) -> Pending {
    ASKED.store(0, Ordering::SeqCst);
    let device = Device { device_code: code.into(), expires_in, ..ask_device().unwrap() };
    let pending = Pending { device: Some(device), ..Pending::new(Github) };
    save(PENDING, &pending).unwrap();
    pending
}

#[test]
fn device_login_needs_no_service_or_secret() {
    let _one = world();
    assert_eq!(ask_device().unwrap().user_code, "WDJB-MJHT");
    let waits = Mutex::new(Vec::new());
    let done = wait_device(&start_device("d-ok", 900), |s| waits.lock().unwrap().push(s));
    assert_eq!(done, Some(Ok("me".into())));
    // 每次先等再问；被要求放慢就放慢；一次没连上接着问。
    assert_eq!(*waits.lock().unwrap(), [5, 5, 10, 10]);
    assert!(load::<Pending>(PENDING).unwrap().is_none());
    let account = load::<Account>("github").unwrap().unwrap();
    assert_eq!((account.access.as_str(), account.device), ("ghu", true));

    // 续期也直接找 GitHub。
    assert_eq!(token(Duration::from_secs(100_000)).unwrap(), "ghu2");
    let renewed = load::<Account>("github").unwrap().unwrap();
    assert_eq!((renewed.refresh.as_deref(), renewed.device), (Some("ghr2"), true));
    let put = |refresh: &str, expires: u64| save("github", &Account { refresh: Some(refresh.into()), expires: Some(expires), ..account.clone() }).unwrap();
    for refresh in ["ghr-down", "ghr-odd"] {
        put(refresh, now() + 30);
        assert_eq!(token(Duration::from_secs(60)).unwrap(), "ghu", "没续上时先用着旧的");
        put(refresh, now() - 30);
        assert!(token(Duration::ZERO).unwrap_err().contains("GitHub"));
        assert!(saved(Github).is_some(), "GitHub 出错不能让用户退出登录");
    }
    put("ghr-dead", now() - 30);
    assert_eq!(token(Duration::ZERO).unwrap_err(), Github.expired());
    assert!(saved(Github).is_none());
}

#[test]
fn device_login_can_fail_or_be_replaced() {
    let _one = world();
    signed_in("old", None, 1000);
    let fail = |code: &str, expires_in: u64| wait_device(&start_device(code, expires_in), |_| {}).unwrap().unwrap_err();
    assert!(fail("access_denied", 900).contains("取消"));
    assert!(fail("expired_token", 900).contains("过期"));
    assert!(fail("authorization_pending", 0).contains("过期"), "到点就不再问");
    assert!(fail("device_flow_disabled", 900).contains("Enable Device Flow"));
    assert!(load::<Pending>(PENDING).unwrap().is_none());

    // 等的时候又开始了一次登录，旧的不再出声，也不影响新的。
    let old = start_device("d-ok", 900);
    let new = start_device("d-ok", 900);
    assert_eq!(wait_device(&old, |_| {}), None);
    assert_eq!(ASKED.load(Ordering::SeqCst), 0);
    assert_eq!(load::<Pending>(PENDING).unwrap().unwrap().verifier, new.verifier);
    assert_eq!(saved(Github).as_deref(), Some("old"), "没登录成功时保留原来的账号");
}

/// 更新应用后，以前登录的账号还能用。
#[test]
fn accounts_saved_before_device_login_still_load() {
    let account: Account = serde_json::from_str(r#"{"login":"me","access":"a","refresh":"r","expires":1}"#).unwrap();
    assert!(!account.device);
}

#[test]
#[ignore]
fn real_github_accepts_our_client() {
    let status = agent("https://").get("https://api.github.com/zen").call().unwrap().status();
    assert_eq!(status.as_u16(), 200);
}
