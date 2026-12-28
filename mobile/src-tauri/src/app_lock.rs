// 启动应用时先验证是不是本人。只挡住界面，和加密内容（crypto.rs、biometry.rs）没有关系：
// 不读写任何密钥，通过了也不会解开加密内容。
//
// 用的是系统的“设备主人”验证：先面容或指纹，认不出来时可以输手机的锁屏密码，不会把自己关在外面。
// 只有 iOS 实现了，Android 等工程生成后再接。

use tauri::AppHandle;

use crate::git::blocking;

/// 弹出系统验证，等用户完成。返回 "ok"、"cancelled"，或者 "unavailable"：手机没有设锁屏密码，没法验证。
#[tauri::command]
pub async fn app_lock_verify(app: AppHandle, reason: String) -> Result<&'static str, String> {
    blocking(move || system::verify(&app, &reason)).await
}

#[cfg(target_os = "ios")]
mod system {
    use std::sync::mpsc;
    use std::time::Duration;

    use block2::RcBlock;
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{msg_send, MainThreadMarker};
    use objc2_foundation::NSString;
    use objc2_ui_kit::{UIApplication, UIApplicationState};
    use tauri::AppHandle;

    use crate::biometry;

    /// LAPolicyDeviceOwnerAuthentication
    const OWNER: isize = 2;

    pub fn verify(app: &AppHandle, reason: &str) -> Result<&'static str, String> {
        // 刚启动或刚回到应用时，系统还没把它当成前台，这时弹验证会直接失败。
        if !(0..30).any(|n| {
            if n > 0 {
                std::thread::sleep(Duration::from_millis(100));
            }
            in_front(app)
        }) {
            return Ok("cancelled");
        }
        let context = biometry::context().ok_or("这台设备不能验证身份")?;
        let (tx, rx) = mpsc::channel();
        let reply = RcBlock::new(move |ok: Bool, error: *mut AnyObject| {
            let code: isize = if ok.as_bool() || error.is_null() { 0 } else { unsafe { msg_send![error, code] } };
            let _ = tx.send((ok.as_bool(), code));
        });
        let reason = NSString::from_str(reason);
        unsafe {
            let _: () = msg_send![&*context, evaluatePolicy: OWNER, localizedReason: &*reason, reply: &*reply];
        }
        match rx.recv().map_err(|e| e.to_string())? {
            (true, _) => Ok("ok"),
            // LAError：用户取消、系统取消（离开了应用）、应用取消、不在前台。
            (_, -2 | -4 | -9 | -1004) => Ok("cancelled"),
            // passcodeNotSet
            (_, -5) => Ok("unavailable"),
            // authenticationFailed
            (_, -1) => Err("没有认出来，请再试一次".into()),
            (_, code) => Err(format!("验证没有完成（{code}）")),
        }
    }

    fn in_front(app: &AppHandle) -> bool {
        let (tx, rx) = mpsc::channel();
        let asked = app.run_on_main_thread(move || {
            let active = MainThreadMarker::new()
                .is_some_and(|main| UIApplication::sharedApplication(main).applicationState() == UIApplicationState::Active);
            let _ = tx.send(active);
        });
        asked.is_ok() && rx.recv().unwrap_or(false)
    }
}

// 电脑上调试和 Android 上，设置里没有这个选项。
#[cfg(not(target_os = "ios"))]
mod system {
    pub fn verify(_app: &tauri::AppHandle, _reason: &str) -> Result<&'static str, String> {
        Ok("unavailable")
    }
}
