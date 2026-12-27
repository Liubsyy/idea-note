// GitHub、Gitee 登录，选择仓库和新建仓库。
//
// 登录走官方网页授权：在系统浏览器里打开登录页，同意后跳回应用，带回一次性的授权码；
// 授权码由登录服务（mobile/auth-service）换成令牌，因为换取时要用应用密钥。
// 没有登录服务时，GitHub 改用设备授权：应用显示验证码，用户在网页上输入并同意，应用自己去取令牌。
// 这种方式登录和续期都不用密钥。Gitee 没有设备授权。
// 令牌会过期（GitHub 8 小时，Gitee 一天），用刷新令牌续期；刷新令牌用过就作废，拿到新的要马上存好。

use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rand::RngCore;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Url};
use tauri_plugin_opener::OpenerExt;

use crate::git::{blocking, Result};
use crate::{git_http, tokens};

/// 钥匙串里正在进行的登录。已登录的账号用平台的代号作条目名。
const PENDING: &str = "login";
/// 打开浏览器后这么久没回来，这次登录作废。
const PENDING_FOR: u64 = 30 * 60;
const MAX_PAGES: usize = 20;

/* ---------------------------------- 平台 --------------------------------- */

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Platform {
    Github,
    Gitee,
}

use Platform::{Gitee, Github};

#[derive(Deserialize)]
struct Config {
    /// 登录服务的地址。
    service: String,
    github: Site,
    #[serde(default)]
    gitee: Site,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Site {
    client_id: String,
    /// GitHub 应用的网址名，github.com/apps/ 后面那一段。Gitee 没有。
    app: String,
    /// 有登录服务也用设备授权。登录服务只配了 Gitee 时用。
    device: bool,
    /// 调试时换成模拟的平台。
    web: Option<String>,
    api: Option<String>,
}

/// 都是公开的信息，随应用打包。调试时可以用环境变量换成模拟的平台。
fn config() -> &'static Config {
    static CONFIG: OnceLock<Config> = OnceLock::new();
    CONFIG.get_or_init(|| {
        #[cfg(debug_assertions)]
        if let Some(config) = std::env::var("IDEANOTE_LOGIN").ok().and_then(|c| serde_json::from_str(&c).ok()) {
            return config;
        }
        serde_json::from_str(include_str!("../login.json")).expect("login.json 格式不对")
    })
}

fn service() -> &'static str {
    config().service.trim_end_matches('/')
}

impl Platform {
    pub const ALL: [Platform; 2] = [Github, Gitee];

    /// 代号，用在钥匙串、.git/config 和登录服务的地址里。
    pub fn key(self) -> &'static str {
        match self {
            Github => "github",
            Gitee => "gitee",
        }
    }

    pub fn from_key(key: &str) -> Option<Platform> {
        Platform::ALL.into_iter().find(|p| p.key() == key)
    }

    fn name(self) -> &'static str {
        match self {
            Github => "GitHub",
            Gitee => "Gitee",
        }
    }

    fn site(self) -> &'static Site {
        match self {
            Github => &config().github,
            Gitee => &config().gitee,
        }
    }

    fn web(self) -> &'static str {
        self.site().web.as_deref().unwrap_or(match self {
            Github => "https://github.com",
            Gitee => "https://gitee.com",
        })
    }

    fn api(self) -> &'static str {
        self.site().api.as_deref().unwrap_or(match self {
            Github => "https://api.github.com",
            Gitee => "https://gitee.com/api/v5",
        })
    }

    /// 登录要不要用验证码，也就是设备授权。
    fn device(self) -> bool {
        self == Github && (self.site().device || service().is_empty())
    }

    fn configured(self) -> bool {
        // 授权码和刷新令牌会经过登录服务，不能明文传。
        let safe = service().starts_with("https://") || cfg!(debug_assertions) && service().starts_with("http://");
        (safe || self.device()) && !self.site().client_id.is_empty() && (self != Github || !self.site().app.is_empty())
    }

    /// 令牌只能发给它自己的平台。
    fn owns(self, url: &str) -> bool {
        url.strip_prefix(self.web()).is_some_and(|rest| rest.starts_with('/'))
    }

    fn logged_out(self) -> String {
        format!("还没有登录 {}，登录后再同步", self.name())
    }

    fn expired(self) -> String {
        format!("{} 登录已失效，请重新登录", self.name())
    }
}

/* ---------------------------------- 账号 --------------------------------- */

#[derive(Serialize, Deserialize, Clone)]
struct Account {
    login: String,
    access: String,
    refresh: Option<String>,
    /// 到期时间，秒。没有时表示不过期。
    expires: Option<u64>,
    /// 用设备授权得到的，续期时直接找 GitHub。
    #[serde(default)]
    device: bool,
}

impl Account {
    fn lasts(&self, spare: Duration) -> bool {
        self.expires.is_none_or(|at| at > now() + spare.as_secs())
    }
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// 读写账号时排队：两处同时续期的话，后一处手里的刷新令牌已经作废，会被误当成登录失效。
fn lock() -> MutexGuard<'static, ()> {
    static LOCK: Mutex<()> = Mutex::new(());
    LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

fn load<T: DeserializeOwned>(key: &str) -> Result<Option<T>> {
    Ok(tokens::load(key)?.and_then(|saved| serde_json::from_str(&saved).ok()))
}

fn save(key: &str, value: &impl Serialize) -> Result<()> {
    tokens::save(key, &serde_json::to_string(value).map_err(|e| e.to_string())?)
}

/// 可用的账号，令牌至少还能用 `spare` 这么久，快到期时先续期。
fn current(platform: Platform, spare: Duration) -> Result<Account> {
    let _guard = lock();
    let key = platform.key();
    let account: Account = load(key)?.ok_or_else(|| platform.logged_out())?;
    if account.lasts(spare) {
        return Ok(account);
    }
    let Some(refresh) = account.refresh.clone() else {
        tokens::delete(key)?;
        return Err(platform.expired());
    };
    let renewed = match account.device {
        true => renew(&refresh),
        false => exchange(platform, "refresh", json!({ "refresh_token": refresh })),
    };
    match renewed {
        Ok(fresh) => {
            let mut account = fresh.account(account.login, account.device);
            // 平台没有给新的刷新令牌，就是旧的还能用。
            account.refresh = account.refresh.or(Some(refresh));
            save(key, &account)?;
            Ok(account)
        }
        Err(Refused::Expired) => {
            tokens::delete(key)?;
            Err(platform.expired())
        }
        // 暂时连不上，手上的还没到期就接着用。
        Err(Refused::Other(_)) if account.lasts(Duration::ZERO) => Ok(account),
        Err(Refused::Other(why)) => Err(why),
    }
}

/// 用 Git 访问这个仓库时的用户名和令牌。
pub fn git_login(platform: Platform, url: &str, spare: Duration) -> Result<(String, String)> {
    if !platform.owns(url) {
        return Err(format!("{0} 登录只能用于 {0} 上的仓库", platform.name()));
    }
    let account = current(platform, spare)?;
    let username = match platform {
        Github => "x-access-token".into(),
        Gitee => account.login,
    };
    Ok((username, account.access))
}

/// Git 服务器拒绝了这个令牌。先问平台令牌还有没有效，免得只是没有权限就让用户退出登录。
pub fn refused(platform: Platform, access: &str) -> String {
    match call::<User>(platform, access, "/user", None) {
        Err(why) => why,
        Ok(_) if platform == Github => "Idea Note 不能访问这个仓库，在同步页的「授权的仓库」里把它加上".into(),
        Ok(_) => format!("登录的 {} 账号没有这个仓库的权限，或者仓库已经不在了", platform.name()),
    }
}

/// 平台说这个令牌已经失效，多半是用户在网页上取消了授权。
fn rejected(platform: Platform, access: &str) -> String {
    let _guard = lock();
    if let Ok(Some(account)) = load::<Account>(platform.key()) {
        if account.access == access {
            let _ = tokens::delete(platform.key());
        }
    }
    platform.expired()
}

/* --------------------------------- 登录服务 -------------------------------- */

#[derive(Deserialize)]
struct Fresh {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: Option<u64>,
}

impl Fresh {
    fn account(self, login: String, device: bool) -> Account {
        Account {
            login,
            access: self.access_token,
            refresh: self.refresh_token,
            expires: self.expires_in.map(|s| now() + s),
            device,
        }
    }
}

/// 访问登录服务和平台接口用。GitHub 的接口会用 403 拒绝自称 git/ 的客户端，所以不和 Git 传输用同一个名字。
fn agent(site: &str) -> ureq::Agent {
    git_http::agent(site.starts_with("https://"), "idea-note")
}

enum Refused {
    /// 授权码或刷新令牌已经不能用了，只能重新登录。
    Expired,
    Other(String),
}

fn exchange(platform: Platform, what: &str, body: Value) -> Result<Fresh, Refused> {
    let service = service();
    let failed = |why: &str| Refused::Other(format!("{why}，稍后再试"));
    let mut response = agent(service)
        .post(format!("{service}/{}/{what}", platform.key()))
        .header("content-type", "application/json")
        .send(body.to_string())
        .map_err(|_| failed("连不上登录服务"))?;
    match response.status().as_u16() {
        200 => {}
        400 => return Err(Refused::Expired),
        code => return Err(failed(&format!("登录服务出错（{code}）"))),
    }
    let text = response.body_mut().read_to_string().map_err(|_| failed("连不上登录服务"))?;
    serde_json::from_str(&text).map_err(|_| failed("登录服务返回的内容不对"))
}

/* --------------------------------- 设备授权 -------------------------------- */

#[derive(Serialize, Deserialize, Clone)]
struct Device {
    /// 应用自己取令牌用的，不给用户看。
    device_code: String,
    /// 用户在网页上输入的，如 WDJB-MJHT。
    user_code: String,
    /// 多少秒后作废。
    expires_in: u64,
    /// 至少隔多少秒问一次。
    interval: u64,
}

/// 直接向 GitHub 要验证码或令牌。成功和失败都回 JSON，失败的原因在 `error` 里；Err 表示这次没问成。
fn oauth(path: &str, form: &[(&str, &str)]) -> Result<Value> {
    let web = Github.web();
    let offline = || "连不上 GitHub，检查网络后再试".to_string();
    let form = [&[("client_id", Github.site().client_id.as_str())], form].concat();
    let mut response = agent(web)
        .post(format!("{web}{path}"))
        .header("accept", "application/json")
        .send_form(form)
        .map_err(|_| offline())?;
    let status = response.status().as_u16();
    if status == 429 || status >= 500 {
        return Err(format!("GitHub 出错了（{status}），稍后再试"));
    }
    let text = response.body_mut().read_to_string().map_err(|_| offline())?;
    serde_json::from_str(&text).map_err(|_| "GitHub 返回的内容不对，稍后再试".into())
}

fn unexpected(error: &str) -> String {
    match error {
        "device_flow_disabled" => "GitHub 应用没有开启设备授权（Enable Device Flow）".into(),
        "incorrect_client_credentials" | "Not Found" => "GitHub 不认识这个应用，检查 login.json 里的 clientId".into(),
        _ => format!("GitHub 没有完成登录（{error}）"),
    }
}

fn ask_device() -> Result<Device> {
    let reply = oauth("/login/device/code", &[])?;
    match reply["error"].as_str() {
        Some(error) => Err(unexpected(error)),
        None => serde_json::from_value(reply).map_err(|_| "GitHub 返回的内容不对，稍后再试".into()),
    }
}

/// 续期。设备授权得到的令牌不用应用密钥。
fn renew(refresh: &str) -> Result<Fresh, Refused> {
    let form = [("grant_type", "refresh_token"), ("refresh_token", refresh)];
    let reply = oauth("/login/oauth/access_token", &form).map_err(Refused::Other)?;
    match reply["error"].as_str() {
        Some("bad_refresh_token") => Err(Refused::Expired),
        Some(error) => Err(Refused::Other(format!("GitHub 登录没能续期（{error}），稍后再试"))),
        None => serde_json::from_value(reply).map_err(|_| Refused::Other("GitHub 返回的内容不对，稍后再试".into())),
    }
}

/// 隔一会儿问一次，直到用户在网页上同意、取消，或者验证码过期。返回 None 表示这次登录已经被新的取代。
fn wait_device(pending: &Pending, sleep: impl Fn(u64)) -> Option<Result<String>> {
    let device = pending.device.as_ref()?;
    // 读不到钥匙串多半是手机锁屏了，不算被取代。
    let ours = || load::<Pending>(PENDING).map_or(true, |p| p.is_some_and(|p| p.verifier == pending.verifier));
    let form = [("device_code", device.device_code.as_str()), ("grant_type", "urn:ietf:params:oauth:grant-type:device_code")];
    let mut interval = device.interval.max(1);
    let result = loop {
        sleep(interval);
        if !ours() {
            return None;
        }
        if pending.at + device.expires_in <= now() {
            break Err("验证码过期了，请重新登录".into());
        }
        // 切到浏览器时系统会断开应用的网络，所以没问成就下次再问。
        let Ok(reply) = oauth("/login/oauth/access_token", &form) else { continue };
        match reply["error"].as_str() {
            Some("authorization_pending") => {}
            Some("slow_down") => interval = reply["interval"].as_u64().unwrap_or(0).max(interval + 5),
            Some("access_denied") => break Err("你在 GitHub 上取消了授权".into()),
            Some("expired_token" | "incorrect_device_code" | "bad_verification_code") => break Err("验证码过期了，请重新登录".into()),
            Some(error) => break Err(unexpected(error)),
            None => break serde_json::from_value(reply).map_err(|_| "GitHub 返回的内容不对，稍后再试".into()),
        }
    };
    let result = result.and_then(|fresh: Fresh| identify(Github, fresh, true));
    let _guard = lock();
    if !ours() {
        return None;
    }
    let _ = tokens::delete(PENDING);
    Some(result.and_then(|account| save(Github.key(), &account).map(|()| account.login)))
}

fn watch(app: &AppHandle, pending: Pending) {
    let app = app.clone();
    std::thread::spawn(move || {
        if let Some(result) = wait_device(&pending, |seconds| std::thread::sleep(Duration::from_secs(seconds))) {
            announce(&app, Github, result);
        }
    });
}

/// 应用启动时，接着等上次没完成的验证码登录：用户在浏览器里时，系统可能结束了应用。
pub fn resume(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        if let Ok(Some(pending)) = load::<Pending>(PENDING) {
            if pending.device.is_some() {
                watch(&app, pending);
            }
        }
    });
}

/* ----------------------------------- 登录 ---------------------------------- */

#[derive(Serialize, Deserialize)]
struct Pending {
    platform: Platform,
    verifier: String,
    at: u64,
    /// 用设备授权登录时才有。
    #[serde(default)]
    device: Option<Device>,
}

impl Pending {
    fn new(platform: Platform) -> Pending {
        let mut bytes = [0; 32];
        rand::rngs::OsRng.fill_bytes(&mut bytes);
        Pending { platform, verifier: URL_SAFE_NO_PAD.encode(bytes), at: now(), device: None }
    }

    /// verifier 的摘要，既是 PKCE 的 code_challenge，也用作 state。
    fn state(&self) -> String {
        URL_SAFE_NO_PAD.encode(Sha256::digest(&self.verifier))
    }
}

/// 登录完成后打开应用的地址。用应用标识作协议名，不会和别的应用重复。
/// 要和 tauri.conf.json、GitHub 应用、登录服务里的一致。
fn link(app: &str, platform: Platform) -> String {
    format!("{app}://login/{}", platform.key())
}

/// 平台把浏览器送回哪里。GitHub 直接打开应用；Gitee 没有 PKCE，先回到登录服务，把授权码加密后再打开应用。
fn callback(app: &str, platform: Platform) -> String {
    match platform {
        Github => link(app, platform),
        Gitee => format!("{}/gitee/callback", service()),
    }
}

fn authorize_url(app: &str, pending: &Pending) -> String {
    let platform = pending.platform;
    let path = match platform {
        Github => "/login/oauth/authorize",
        Gitee => "/oauth/authorize",
    };
    let state = pending.state();
    let mut url = Url::parse(&format!("{}{path}", platform.web())).expect("平台地址不对");
    let mut query = url.query_pairs_mut();
    query
        .append_pair("client_id", &platform.site().client_id)
        .append_pair("redirect_uri", &callback(app, platform))
        .append_pair("state", &state);
    match platform {
        Github => query
            .append_pair("code_challenge", &state)
            .append_pair("code_challenge_method", "S256")
            .append_pair("prompt", "select_account"),
        Gitee => query.append_pair("response_type", "code").append_pair("scope", "user_info projects"),
    };
    drop(query);
    url.into()
}

/// 从浏览器跳回来了。返回 None 表示和登录无关，或者不是这台手机发起的。
fn finish(app: &str, url: &str) -> Option<(Platform, Result<String>)> {
    let platform = Platform::ALL.into_iter().find(|p| url.split('?').next() == Some(&link(app, *p)))?;
    let query = Url::parse(url).ok()?;
    let get = |name: &str| query.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned());
    let pending: Pending = {
        // 同一个地址可能送来两次，只认第一次。
        let _guard = lock();
        let pending: Pending = load(PENDING).ok()??;
        if pending.platform != platform || get("state")? != pending.state() {
            return None;
        }
        let _ = tokens::delete(PENDING);
        pending
    };
    let result = if pending.at + PENDING_FOR < now() {
        Err("登录超时了，请重新登录".into())
    } else {
        match get("code") {
            Some(code) => sign_in(app, &pending, &code),
            None => Err(match get("error").as_deref() {
                Some("access_denied") => format!("你在 {} 上取消了授权", platform.name()),
                other => format!("{} 没有完成登录（{}）", platform.name(), other.unwrap_or("未知原因")),
            }),
        }
    };
    Some((platform, result))
}

fn sign_in(app: &str, pending: &Pending, code: &str) -> Result<String> {
    let platform = pending.platform;
    let body = json!({ "code": code, "code_verifier": pending.verifier, "redirect_uri": callback(app, platform) });
    let fresh = exchange(platform, "token", body).map_err(|e| match e {
        Refused::Expired => "这次授权已经失效，请重新登录".to_string(),
        Refused::Other(why) => why,
    })?;
    let account = identify(platform, fresh, false)?;
    let _guard = lock();
    save(platform.key(), &account)?;
    Ok(account.login)
}

/// 问平台这个令牌是谁的。
fn identify(platform: Platform, fresh: Fresh, device: bool) -> Result<Account> {
    let user: User = call(platform, &fresh.access_token, "/user", None)?;
    Ok(fresh.account(user.login, device))
}

/// 登录的结果，发给界面。
#[derive(Serialize, Clone)]
struct Outcome {
    platform: Platform,
    login: Option<String>,
    error: Option<String>,
}

pub fn opened(app: &AppHandle, urls: Vec<Url>) {
    let app = app.clone();
    std::thread::spawn(move || {
        for (platform, result) in urls.iter().filter_map(|url| finish(&app.config().identifier, url.as_str())) {
            announce(&app, platform, result);
        }
    });
}

fn announce(app: &AppHandle, platform: Platform, result: Result<String>) {
    let (login, error) = match result {
        Ok(login) => (Some(login), None),
        Err(e) => (None, Some(e)),
    };
    let _ = app.emit("account-login", Outcome { platform, login, error });
}

/* ----------------------------------- 接口 ---------------------------------- */

#[derive(Deserialize)]
struct User {
    login: String,
}

#[derive(Deserialize)]
struct Installations {
    installations: Vec<Installation>,
}
#[derive(Deserialize)]
struct Installation {
    id: u64,
}

#[derive(Deserialize)]
struct Repositories {
    repositories: Vec<Repository>,
}
#[derive(Deserialize)]
struct Repository {
    /// 在 Gitee 上可以是中文，和网址里的不一定相同。
    name: String,
    full_name: String,
    private: bool,
    /// Gitee 没有这一项，它的 html_url 就是克隆地址。
    clone_url: Option<String>,
    html_url: String,
    pushed_at: Option<String>,
    #[serde(default, alias = "permission")]
    permissions: Value,
}

#[derive(Serialize, Debug)]
pub struct Repo {
    name: String,
    /// 带所有者的名字，如 me/notes。
    full_name: String,
    private: bool,
    url: String,
    pushed_at: Option<String>,
    writable: bool,
}

impl From<Repository> for Repo {
    fn from(r: Repository) -> Self {
        Repo {
            name: r.name,
            full_name: r.full_name,
            private: r.private,
            url: r.clone_url.unwrap_or(r.html_url),
            pushed_at: r.pushed_at,
            writable: r.permissions["push"] != false,
        }
    }
}

/// 有 `body` 时用 POST。
fn call<T: DeserializeOwned>(platform: Platform, token: &str, path: &str, body: Option<Value>) -> Result<T> {
    let (api, name) = (platform.api(), platform.name());
    let agent = agent(api);
    let url = format!("{api}{path}");
    let auth = format!("Bearer {token}");
    let mut headers = vec![("authorization", auth.as_str()), ("content-type", "application/json")];
    if platform == Github {
        headers.extend([("accept", "application/vnd.github+json"), ("x-github-api-version", "2026-03-10")]);
    }
    let result = match body {
        None => headers.iter().fold(agent.get(url), |r, (k, v)| r.header(*k, *v)).call(),
        Some(body) => headers.iter().fold(agent.post(url), |r, (k, v)| r.header(*k, *v)).send(body.to_string()),
    };
    let offline = |_| format!("连不上 {name}，检查网络");
    let mut response = result.map_err(offline)?;
    let status = response.status().as_u16();
    let limited = response.headers().get("x-ratelimit-remaining").is_some_and(|v| v == "0");
    let text = response.body_mut().read_to_string().map_err(offline)?;
    match status {
        200 | 201 => serde_json::from_str(&text).map_err(|_| format!("{name} 返回的内容不对，稍后再试")),
        401 => Err(rejected(platform, token)),
        403 | 429 if limited || status == 429 || text.contains("Rate Limit") => Err(format!("{name} 暂时限制了访问次数，稍后再试")),
        403 | 404 => Err(NO_PERMISSION.into()),
        400 | 422 => Err(INVALID.into()),
        code => Err(format!("{name} 出错了（{code}），稍后再试")),
    }
}

const NO_PERMISSION: &str = "没有得到这项操作的授权";
const INVALID: &str = "这个请求没有被接受";
const PAGE: usize = 100;

/// 一页页取完。
fn pages<P: DeserializeOwned, T>(platform: Platform, token: &str, path: &str, take: impl Fn(P) -> Vec<T>) -> Result<Vec<T>> {
    let mut all = Vec::new();
    for page in 1..=MAX_PAGES {
        let items = take(call(platform, token, &format!("{path}?per_page={PAGE}&page={page}"), None)?);
        let last = items.len() < PAGE;
        all.extend(items);
        if last {
            break;
        }
    }
    Ok(all)
}

/// 能用的仓库，最近推送的在前。None 表示还没有在 GitHub 上授权过任何仓库；Gitee 一次授权账号下的全部仓库。
fn repos(platform: Platform, token: &str) -> Result<Option<Vec<Repo>>> {
    let mut all: Vec<Repository> = Vec::new();
    match platform {
        Gitee => all = pages(platform, token, "/user/repos", |p| p)?,
        Github => {
            let installations = pages(platform, token, "/user/installations", |p: Installations| p.installations)?;
            if installations.is_empty() {
                return Ok(None);
            }
            for Installation { id } in installations {
                let path = format!("/user/installations/{id}/repositories");
                all.extend(pages(platform, token, &path, |p: Repositories| p.repositories)?);
            }
        }
    }
    // 同一个平台的时间格式和时区都相同，可以直接按文字比较。
    all.sort_by(|a, b| b.pushed_at.cmp(&a.pushed_at));
    Ok(Some(all.into_iter().map(Repo::from).collect()))
}

fn create(platform: Platform, token: &str, name: &str) -> Result<Repo> {
    let made: Result<Repository> = call(platform, token, "/user/repos", Some(json!({ "name": name, "private": true })));
    made.map(Repo::from).map_err(|e| match e.as_str() {
        NO_PERMISSION => format!("没有新建仓库的权限。先在 {} 网页上建好仓库，再回来选择", platform.name()),
        INVALID => format!("建不了「{name}」，可能已经有同名的仓库"),
        _ => e,
    })
}

/* ----------------------------------- 命令 ---------------------------------- */

#[derive(Serialize)]
pub struct Info {
    platform: Platform,
    /// 应用里填好了登录配置。没填时界面不出现这个平台。
    configured: bool,
    /// 登录时要显示验证码。
    device: bool,
    login: Option<String>,
    web: &'static str,
}

#[tauri::command]
pub async fn account_list() -> Result<Vec<Info>> {
    blocking(|| {
        let _guard = lock();
        let info = |platform: Platform| {
            let login = load::<Account>(platform.key())?.map(|a| a.login);
            Ok(Info { platform, configured: platform.configured(), device: platform.device(), login, web: platform.web() })
        };
        Platform::ALL.into_iter().map(info).collect()
    })
    .await
}

/// 开始登录，结果由 account-login 事件告诉界面。
/// 用设备授权时返回验证码，等用户看到后再由界面打开浏览器；其他情况直接打开浏览器。
#[tauri::command]
pub async fn account_login(app: AppHandle, platform: Platform) -> Result<Option<String>> {
    if !platform.configured() {
        return Err(format!("这个版本没有配置 {} 登录", platform.name()));
    }
    blocking(move || {
        // 存进钥匙串：在浏览器里登录时，系统可能已经结束了应用。
        let device = if platform.device() { Some(ask_device()?) } else { None };
        let code = device.as_ref().map(|d| d.user_code.clone());
        let pending = Pending { device, ..Pending::new(platform) };
        {
            let _guard = lock();
            save(PENDING, &pending)?;
        }
        match code {
            Some(_) => watch(&app, pending),
            None => open(&app, authorize_url(&app.config().identifier, &pending))?,
        }
        Ok(code)
    })
    .await
}

/// 打开 GitHub 上输入验证码的页面。
#[tauri::command]
pub async fn github_enter_code(app: AppHandle) -> Result<()> {
    open(&app, format!("{}/login/device", Github.web()))
}

fn open(app: &AppHandle, url: String) -> Result<()> {
    app.opener().open_url(url, None::<&str>).map_err(|e| format!("打不开浏览器：{e}"))
}

#[tauri::command]
pub async fn account_logout(platform: Platform) -> Result<()> {
    blocking(move || {
        let _guard = lock();
        tokens::delete(platform.key())
    })
    .await
}

/// 打开 GitHub 上选择授权仓库的页面。Gitee 不能按仓库授权。
#[tauri::command]
pub async fn github_choose_repos(app: AppHandle) -> Result<()> {
    open(&app, format!("{}/apps/{}/installations/new", Github.web(), Github.site().app))
}

#[tauri::command]
pub async fn account_repos(platform: Platform) -> Result<Option<Vec<Repo>>> {
    blocking(move || repos(platform, &current(platform, Duration::from_secs(60))?.access)).await
}

#[tauri::command]
pub async fn account_create_repo(platform: Platform, name: String) -> Result<Repo> {
    blocking(move || create(platform, &current(platform, Duration::from_secs(60))?.access, name.trim())).await
}

#[cfg(test)]
#[path = "accounts_tests.rs"]
mod tests;
