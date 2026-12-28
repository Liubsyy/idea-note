// git2 的 HTTPS 传输：git2 只管 Git 协议，收发交给 ureq + rustls。
//
// libgit2 自带的 HTTPS 在 iOS、Android 上各用一套系统库，Android 上还常常找不到证书。
// 这里两个平台走同一套代码，证书随应用打包。
//
// git2 的传输是全局注册的，拿不到“这次用哪个令牌”，所以调用前把登录信息放进当前线程的
// Session；git2 在同一个线程里回调，取到的就是这一次的。

use std::cell::RefCell;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::sync::mpsc::{sync_channel, Receiver, RecvTimeoutError};
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use base64::Engine;
use git2::transport::{register, Service, SmartSubtransport, SmartSubtransportStream, Transport};
use ureq::ResponseExt;

/// 连上以后这么久没有新数据，就当网络断了。
const IDLE: Duration = Duration::from_secs(30);
/// 推送时服务器要先处理完整个包才回话，等久一点。
const WAIT_RESPONSE: Duration = Duration::from_secs(120);
/// 更大的推送内容放临时文件，不占内存。
const IN_MEMORY: usize = 4 * 1024 * 1024;

#[derive(Default)]
struct Session {
    auth: Option<String>,
    /// 这次失败的原因。libgit2 会把它换成自己的英文说明，所以另外记下来。
    error: Mutex<Option<String>>,
    /// 服务器拒绝时的状态码。
    refused: AtomicU16,
}

thread_local! {
    static SESSION: RefCell<Arc<Session>> = RefCell::default();
}

/// 带着登录信息执行一次联网操作，失败时返回能直接给用户看的说明。
pub fn with_login<T>(
    login: Option<(&str, &str)>,
    run: impl FnOnce() -> Result<T, git2::Error>,
) -> Result<T, Failure> {
    setup();
    let auth = login.map(|(user, token)| {
        let pair = base64::engine::general_purpose::STANDARD.encode(format!("{user}:{token}"));
        format!("Basic {pair}")
    });
    let session = Arc::new(Session { auth, ..Default::default() });
    SESSION.with(|s| s.replace(session.clone()));
    let result = run();
    SESSION.with(|s| s.take());
    result.map_err(|git| Failure {
        known: session.error.lock().unwrap().take(),
        refused: session.refused.load(Ordering::Relaxed),
        git,
    })
}

#[derive(Debug)]
pub struct Failure {
    known: Option<String>,
    /// 401、403、404 等，没有时是 0。
    pub refused: u16,
    pub git: git2::Error,
}

impl From<Failure> for String {
    fn from(f: Failure) -> String {
        f.known.unwrap_or_else(|| format!("同步失败：{}", f.git.message()))
    }
}

fn setup() {
    static ONCE: OnceLock<()> = OnceLock::new();
    ONCE.get_or_init(|| {
        for scheme in ["https", "http"] {
            // 只在第一次联网前注册一次，由 OnceLock 保证没有并发。
            unsafe {
                register(scheme, |remote| {
                    let session = SESSION.with(|s| s.borrow().clone());
                    Transport::smart(remote, true, Http { session, base: Arc::default() })
                })
            }
            .expect("注册 Git 传输失败");
        }
    });
}

// ring 不支持后量子算法，所以被标为弃用；换成 aws-lc 要为两个手机平台另备一套 C 编译环境。
#[allow(deprecated)]
pub fn agent(https: bool, user_agent: &str) -> ureq::Agent {
    let tls = ureq::tls::TlsConfig::builder()
        .unversioned_rustls_crypto_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .build();
    ureq::Agent::config_builder()
        .tls_config(tls)
        .https_only(https)
        .http_status_as_error(false)
        // 令牌只发给原来的主机，跳到别处时不带。
        .redirect_auth_headers(ureq::config::RedirectAuthHeaders::SameHost)
        .timeout_connect(Some(Duration::from_secs(15)))
        .timeout_recv_response(Some(WAIT_RESPONSE))
        .user_agent(user_agent)
        .build()
        .into()
}

struct Http {
    session: Arc<Session>,
    /// 服务器把仓库地址跳转到了新位置时，后面的请求直接用新地址。
    base: Arc<Mutex<Option<String>>>,
}

impl SmartSubtransport for Http {
    fn action(&self, url: &str, service: Service) -> Result<Box<dyn SmartSubtransportStream>, git2::Error> {
        let (name, get) = match service {
            Service::UploadPackLs => ("git-upload-pack", true),
            Service::UploadPack => ("git-upload-pack", false),
            Service::ReceivePackLs => ("git-receive-pack", true),
            Service::ReceivePack => ("git-receive-pack", false),
        };
        Ok(Box::new(Exchange {
            session: self.session.clone(),
            base: self.base.clone(),
            url: url.trim_end_matches('/').to_string(),
            name,
            get,
            body: tempfile::SpooledTempFile::new(IN_MEMORY),
            reply: None,
        }))
    }

    fn close(&self) -> Result<(), git2::Error> {
        Ok(())
    }
}

/// 一次请求和它的回应：git2 先写完请求，开始读的时候才真正发出去。
struct Exchange {
    session: Arc<Session>,
    base: Arc<Mutex<Option<String>>>,
    url: String,
    name: &'static str,
    get: bool,
    body: tempfile::SpooledTempFile,
    reply: Option<Reply>,
}

impl Exchange {
    fn fail(&self, message: impl Into<String>) -> io::Error {
        let message = message.into();
        *self.session.error.lock().unwrap() = Some(message.clone());
        io::Error::other(message)
    }

    fn send(&mut self) -> io::Result<Reply> {
        let base = self.base.lock().unwrap().clone().unwrap_or_else(|| self.url.clone());
        // 部分 Git 服务器只认 git/ 开头的客户端。
        let agent = agent(base.starts_with("https://"), "git/2.0 (idea-note)");
        let auth = self.session.auth.as_deref();
        let result = if self.get {
            let mut request = agent.get(format!("{base}/info/refs?service={}", self.name));
            if let Some(auth) = auth {
                request = request.header("authorization", auth);
            }
            request.call()
        } else {
            let length = self.body.seek(SeekFrom::End(0))?;
            self.body.rewind()?;
            let mut request = agent
                .post(format!("{base}/{}", self.name))
                .header("content-type", format!("application/x-{}-request", self.name))
                .header("accept", format!("application/x-{}-result", self.name))
                .header("content-length", length.to_string());
            if let Some(auth) = auth {
                request = request.header("authorization", auth);
            }
            request.send(ureq::SendBody::from_reader(&mut self.body))
        };
        let response = result.map_err(|e| self.fail(explain(&e)))?;
        let status = response.status().as_u16();
        self.session.refused.store(if status == 200 { 0 } else { status }, Ordering::Relaxed);
        match status {
            200 => {}
            401 if auth.is_none() => return Err(self.fail("这个仓库需要用户名和访问令牌")),
            401 => return Err(self.fail("用户名或访问令牌不对，也可能是令牌过期了")),
            403 => return Err(self.fail("这个令牌没有权限，检查它能不能读写这个仓库")),
            404 => return Err(self.fail("找不到这个仓库，检查地址，以及令牌能不能访问它")),
            code => return Err(self.fail(format!("Git 服务器返回了错误（{code}），稍后再试"))),
        }
        let kind = if self.get { "advertisement" } else { "result" };
        let expected = format!("application/x-{}-{kind}", self.name);
        let actual = response.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("");
        if !actual.starts_with(&expected) {
            return Err(self.fail("这个地址不是 Git 仓库"));
        }
        if self.get {
            let landed = response.get_uri().to_string();
            if let Some(new) = landed.split("/info/refs").next().filter(|new| *new != base) {
                if host(new) != host(&base) {
                    return Err(self.fail(format!("仓库搬到了 {new}，请改用这个地址")));
                }
                *self.base.lock().unwrap() = Some(new.to_string());
            }
        }
        Ok(Reply::new(response.into_body().into_reader()))
    }
}

pub fn host(url: &str) -> &str {
    url.split("://").nth(1).unwrap_or(url).split('/').next().unwrap_or("")
}

fn explain(e: &ureq::Error) -> String {
    use ureq::Error::*;
    const CERTIFICATE: &str = "Git 服务器的安全证书有问题，没有继续连接";
    match e {
        Io(io) if io.get_ref().is_some_and(|e| e.is::<rustls::Error>()) => CERTIFICATE.into(),
        HostNotFound | ConnectionFailed | Io(_) => "连不上 Git 服务器，检查网络和仓库地址".into(),
        Timeout(_) => "Git 服务器没有回应，稍后再试".into(),
        Tls(_) | Rustls(_) => CERTIFICATE.into(),
        RequireHttpsOnly(_) => "仓库地址跳转到了不安全的 HTTP，没有继续连接".into(),
        other => format!("连接 Git 服务器失败：{other}"),
    }
}

impl Read for Exchange {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        if self.reply.is_none() {
            self.reply = Some(self.send()?);
        }
        let result = self.reply.as_mut().unwrap().read(out);
        result.map_err(|_| self.fail("网络中断了，稍后再试"))
    }
}

impl Write for Exchange {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        self.body.write(data)
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// 在另一个线程里读回应，这边等不到新数据就放弃。手机换网络时连接常常既不断开、
/// 也不再有数据，直接读会一直卡住。
struct Reply {
    chunks: Receiver<io::Result<Vec<u8>>>,
    current: io::Cursor<Vec<u8>>,
}

impl Reply {
    fn new(body: impl Read + Send + 'static) -> Self {
        Reply { chunks: parts(body), current: io::Cursor::default() }
    }
}

/// 在单独的线程里一段段读。读完或出错后结束；这边不要了，它也会停下并断开连接。
pub fn parts(mut body: impl Read + Send + 'static) -> Receiver<io::Result<Vec<u8>>> {
    let (tx, chunks) = sync_channel(8);
    std::thread::spawn(move || loop {
        let mut buf = vec![0; 64 * 1024];
        let part = body.read(&mut buf).map(|n| {
            buf.truncate(n);
            buf
        });
        let end = !matches!(&part, Ok(b) if !b.is_empty());
        if tx.send(part).is_err() || end {
            return;
        }
    });
    chunks
}

impl Read for Reply {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        if self.current.position() == self.current.get_ref().len() as u64 {
            self.current = match self.chunks.recv_timeout(IDLE) {
                Ok(part) => io::Cursor::new(part?),
                Err(RecvTimeoutError::Timeout) => return Err(io::ErrorKind::TimedOut.into()),
                // 读完以后线程就结束了。
                Err(RecvTimeoutError::Disconnected) => return Ok(0),
            };
        }
        self.current.read(out)
    }
}
