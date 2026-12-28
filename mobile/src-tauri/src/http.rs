// 助手和分享的联网请求。网页里直接请求会被跨域限制拦下，所以由这里代发，回应一段段传回去
// （src/lib/http.ts 把它包成普通的 fetch）。

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::RecvTimeoutError;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::State;

use crate::git::blocking;
use crate::git_http::{agent, parts};
use crate::shares::open_resource;

/// 模型想得久，开始回答前可能要等一会儿。
const WAIT: Duration = Duration::from_secs(300);
/// 开始回应之后，这么久没有新内容就当网络断了。
const IDLE: Duration = Duration::from_secs(120);

#[derive(Default)]
pub struct Requests(Mutex<HashMap<String, Arc<AtomicBool>>>);

#[derive(Deserialize)]
pub struct Request {
    method: String,
    url: String,
    headers: Vec<(String, String)>,
    body: Option<String>,
    /// 上传这个文件的内容，代替 body。大附件不用经过网页。
    file: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "lowercase", tag = "type", content = "value")]
pub enum Event {
    Status(u16),
    Text(String),
    /// 结束。中途断开时是原因。
    End(Option<String>),
}

#[tauri::command]
pub async fn http_fetch(id: String, request: Request, events: Channel<Event>, requests: State<'_, Requests>) -> Result<(), String> {
    let stop = Arc::new(AtomicBool::new(false));
    requests.0.lock().unwrap().insert(id.clone(), stop.clone());
    let done = blocking(move || {
        let result = exchange(request, &stop, |event| events.send(event).is_ok());
        let _ = events.send(Event::End(result.err()));
        Ok(())
    })
    .await;
    requests.0.lock().unwrap().remove(&id);
    done
}

#[tauri::command]
pub fn http_cancel(id: String, requests: State<'_, Requests>) {
    if let Some(stop) = requests.0.lock().unwrap().get(&id) {
        stop.store(true, Ordering::Relaxed);
    }
}

fn exchange(request: Request, stop: &AtomicBool, mut send: impl FnMut(Event) -> bool) -> Result<(), String> {
    let mut builder = ureq::http::Request::builder().method(request.method.as_str()).uri(&request.url);
    for (name, value) in &request.headers {
        builder = builder.header(name, value);
    }
    let agent = agent(request.url.starts_with("https://"), "idea-note");
    // 不跟着跳转：密钥可能放在自定义的请求头里，不能带到别的网站去。
    macro_rules! run {
        ($body:expr) => {{
            let request = builder.body($body).map_err(|_| "服务地址或密钥里有不能用的字符")?;
            let request = agent
                .configure_request(request)
                .max_redirects(0)
                .max_redirects_will_error(false)
                .timeout_recv_response(Some(WAIT))
                .build();
            agent.run(request)
        }};
    }
    let response = match (request.file, request.body) {
        (Some(path), _) => run!(open_resource(&path)?),
        (None, Some(body)) => run!(body),
        (None, None) => run!(()),
    }
    .map_err(|e| explain(&e))?;
    let go = send(Event::Status(response.status().as_u16()));
    let chunks = parts(response.into_body().into_reader());
    let mut rest = Vec::new();
    let mut heard = Instant::now();
    // 界面不要了就退出，读回应的线程随后也会断开连接，服务器不再继续生成。
    while go && !stop.load(Ordering::Relaxed) {
        match chunks.recv_timeout(Duration::from_millis(200)) {
            Ok(part) => {
                let part = part.map_err(|_| "网络中断了，稍后再试")?;
                heard = Instant::now();
                rest.extend(part);
                let text = whole_text(&mut rest);
                if !text.is_empty() && !send(Event::Text(text)) {
                    break;
                }
            }
            Err(RecvTimeoutError::Timeout) if heard.elapsed() > IDLE => return Err("很久没有收到新内容，网络可能断了".into()),
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
    Ok(())
}

/// 取出能完整显示的部分，被截断的半个字留到下一段。
fn whole_text(bytes: &mut Vec<u8>) -> String {
    let end = match std::str::from_utf8(bytes) {
        Err(e) if e.error_len().is_none() => e.valid_up_to(),
        _ => bytes.len(),
    };
    let rest = bytes.split_off(end);
    String::from_utf8_lossy(&std::mem::replace(bytes, rest)).into_owned()
}

fn explain(e: &ureq::Error) -> String {
    use ureq::Error::*;
    match e {
        Io(io) if io.get_ref().is_some_and(|e| e.is::<rustls::Error>()) => "服务器的安全证书有问题，没有继续连接".into(),
        Tls(_) | Rustls(_) => "服务器的安全证书有问题，没有继续连接".into(),
        HostNotFound | ConnectionFailed | Io(_) => "连不上服务器，检查网络和服务地址".into(),
        Timeout(_) => "服务器没有回应，稍后再试".into(),
        BadUri(_) | Http(_) => "服务地址不对".into(),
        other => format!("连接失败：{other}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    /// 收一次请求，按给定的几段回应。返回地址和收到的请求。
    fn serve(pieces: Vec<&'static [u8]>) -> (String, std::thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1/chat", listener.local_addr().unwrap());
        let job = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut got = Vec::new();
            let mut buf = [0; 4096];
            while !String::from_utf8_lossy(&got).contains("完") {
                match stream.read(&mut buf).unwrap() { 0 => break, n => got.extend(&buf[..n]) }
            }
            for piece in pieces {
                if stream.write_all(piece).and_then(|_| stream.flush()).is_err() { break; }
                std::thread::sleep(Duration::from_millis(30));
            }
            String::from_utf8_lossy(&got).into_owned()
        });
        (url, job)
    }

    fn post(url: &str, body: &str) -> Request {
        Request { method: "POST".into(), url: url.into(), headers: vec![("x-api-key".into(), "k".into())], body: Some(body.into()), file: None }
    }

    #[test]
    fn text_arrives_piece_by_piece_without_broken_characters() {
        let word = "好".as_bytes();
        let (url, job) = serve(vec![b"HTTP/1.1 200 OK\r\nconnection: close\r\n\r\n", b"data: ", &word[..2], &word[2..], b"\n"]);
        let mut events = Vec::new();
        exchange(post(&url, "说完"), &AtomicBool::new(false), |e| { events.push(e); true }).unwrap();
        assert_eq!(events[0], Event::Status(200));
        let texts: Vec<_> = events[1..].iter().map(|e| match e { Event::Text(t) => t.as_str(), _ => panic!() }).collect();
        assert!(texts.len() > 1 && texts.concat() == "data: 好\n");
        assert!(job.join().unwrap().to_lowercase().contains("x-api-key: k"));
    }

    #[test]
    fn keys_never_follow_a_redirect() {
        let (url, _job) = serve(vec![b"HTTP/1.1 307 T\r\nlocation: http://127.0.0.1:9/\r\ncontent-length: 0\r\n\r\n"]);
        let mut events = Vec::new();
        exchange(post(&url, "完"), &AtomicBool::new(false), |e| { events.push(e); true }).unwrap();
        assert_eq!(events, [Event::Status(307)]);
    }

    #[test]
    fn stopping_ends_a_reply_that_is_still_coming() {
        let mut pieces: Vec<&[u8]> = vec![b"HTTP/1.1 200 OK\r\n\r\n"];
        pieces.extend(std::iter::repeat_n(&b"x"[..], 200));
        let (url, _job) = serve(pieces);
        let stop = AtomicBool::new(false);
        let begin = Instant::now();
        exchange(post(&url, "完"), &stop, |e| { if matches!(e, Event::Text(_)) { stop.store(true, Ordering::Relaxed); } true }).unwrap();
        assert!(begin.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn a_file_is_uploaded_as_is() {
        let dir = tempfile::tempdir().unwrap();
        let path = std::fs::canonicalize(dir.path()).unwrap().join("图.png");
        std::fs::write(&path, "内容完").unwrap();
        let (url, job) = serve(vec![b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}"]);
        let request = Request { file: Some(path.to_string_lossy().into_owned()), body: None, ..post(&url, "") };
        exchange(request, &AtomicBool::new(false), |_| true).unwrap();
        assert!(job.join().unwrap().ends_with("内容完"));
    }
}
