// 用面容或指纹解锁加密内容。
//
// 打开时要先输一次口令，核对后把主密钥存进系统钥匙串，由系统规定：只有面容或指纹通过才能取出，
// 只留在这台手机上，也不进备份。口令本身不保存。重新录入过面容或指纹，系统会让它作废。
//
// 只有 iOS 实现了。Android 要用 Kotlin 接 BiometricPrompt，等工程生成后再做，在那之前没有这个选项。

use tauri::State;

use crate::crypto::{self, Vault};
use crate::git::blocking;

/// 用户自己取消了，不用提示。
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
const CANCELLED: &str = "cancelled";
/// 钥匙串里没有了，要用口令重新打开。
const GONE: &str = "gone";

/// 这台手机能用哪种："face"、"finger"，不能用时是 None。
#[tauri::command]
pub async fn biometry_kind() -> Result<Option<&'static str>, String> {
    blocking(|| Ok(system::kind())).await
}

/// 返回主密钥的标识，界面据此记住这个笔记本打开了面容或指纹解锁。
#[tauri::command]
pub async fn biometry_enable(workspace: String, secret: String) -> Result<String, String> {
    blocking(move || {
        let (id, key) = crypto::export_key(&workspace, &secret)?;
        system::save(&id, key.as_ref())?;
        Ok(id)
    })
    .await
}

#[tauri::command]
pub async fn biometry_disable(mark: String) -> Result<(), String> {
    blocking(move || {
        forget(&mark);
        Ok(())
    })
    .await
}

/// 系统会弹出面容或指纹验证，通过后解锁。
#[tauri::command]
pub async fn biometry_unlock(workspace: String, vault: State<'_, Vault>) -> Result<(), String> {
    let vault = vault.inner().clone();
    blocking(move || {
        let id = crypto::key_mark(workspace.as_ref()).ok_or(GONE)?;
        let key = system::load(&id)?;
        crypto::unlock_with_key(&workspace, &id, &key, &vault)
    })
    .await
}

pub fn forget(mark: &str) {
    system::delete(mark);
}

#[cfg(all(target_os = "ios", not(test)))]
pub use system::context;

#[cfg(all(target_os = "ios", not(test)))]
mod system {
    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use security_framework::access_control::{ProtectionMode, SecAccessControl};
    use security_framework::passwords::{
        delete_generic_password, generic_password, set_generic_password_options, AccessControlOptions, PasswordOptions,
    };
    use zeroize::Zeroizing;

    const SERVICE: &str = "com.liubs.ideanote.mobile.vault";
    /// LAPolicyDeviceOwnerAuthenticationWithBiometrics
    const WITH_BIOMETRICS: isize = 1;

    /// 一个新的 LAContext，系统的身份验证都从它开始。
    pub fn context() -> Option<Retained<AnyObject>> {
        // 运行时再载入，不用改 Xcode 工程里链接的框架。
        let path = c"/System/Library/Frameworks/LocalAuthentication.framework/LocalAuthentication";
        if unsafe { libc::dlopen(path.as_ptr(), libc::RTLD_LAZY) }.is_null() {
            return None;
        }
        let class = AnyClass::get(c"LAContext")?;
        unsafe { msg_send![class, new] }
    }

    pub fn kind() -> Option<&'static str> {
        let context = context()?;
        unsafe {
            let none = std::ptr::null_mut::<*mut AnyObject>();
            let usable: Bool = msg_send![&*context, canEvaluatePolicy: WITH_BIOMETRICS, error: none];
            if !usable.as_bool() {
                return None;
            }
            // LABiometryType，要在上一步之后读才准。
            let kind: isize = msg_send![&*context, biometryType];
            match kind {
                1 => Some("finger"),
                2 => Some("face"),
                _ => None,
            }
        }
    }

    pub fn save(id: &str, key: &[u8]) -> Result<(), String> {
        let failed = |e| format!("存不进系统钥匙串：{e}");
        let control = SecAccessControl::create_with_protection(
            Some(ProtectionMode::AccessibleWhenPasscodeSetThisDeviceOnly),
            AccessControlOptions::BIOMETRY_CURRENT_SET.bits(),
        )
        .map_err(failed)?;
        // 已经有的要先删掉：改它也得先通过一次验证。
        delete(id);
        let mut options = PasswordOptions::new_generic_password(SERVICE, id);
        options.set_access_control(control);
        set_generic_password_options(key, options).map_err(failed)
    }

    pub fn load(id: &str) -> Result<Zeroizing<Vec<u8>>, String> {
        generic_password(PasswordOptions::new_generic_password(SERVICE, id)).map(Zeroizing::new).map_err(|e| match e.code() {
            // errSecItemNotFound：没有存过，或者重新录入过面容、指纹。
            -25300 => super::GONE.into(),
            // errSecUserCanceled
            -128 => super::CANCELLED.into(),
            // errSecAuthFailed
            -25293 => "没有认出来，请输入口令".into(),
            _ => format!("验证没有完成：{e}"),
        })
    }

    pub fn delete(id: &str) {
        let _ = delete_generic_password(SERVICE, id);
    }
}

// 测试用内存里的一份；电脑上调试和 Android 上 kind 是空的，界面不会走到这里。
#[cfg(any(not(target_os = "ios"), test))]
mod system {
    use std::collections::HashMap;
    use std::sync::Mutex;

    use zeroize::Zeroizing;

    static KEYS: Mutex<Option<HashMap<String, Zeroizing<Vec<u8>>>>> = Mutex::new(None);

    pub fn kind() -> Option<&'static str> {
        None
    }

    pub fn save(id: &str, key: &[u8]) -> Result<(), String> {
        if !cfg!(test) {
            return Err("这台设备不能用面容或指纹解锁".into());
        }
        KEYS.lock().unwrap().get_or_insert_default().insert(id.into(), Zeroizing::new(key.to_vec()));
        Ok(())
    }

    pub fn load(id: &str) -> Result<Zeroizing<Vec<u8>>, String> {
        KEYS.lock().unwrap().as_ref().and_then(|k| k.get(id).cloned()).ok_or_else(|| super::GONE.into())
    }

    pub fn delete(id: &str) {
        KEYS.lock().unwrap().as_mut().map(|k| k.remove(id));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_stored_key_opens_only_the_vault_it_came_from() {
        let dir = tempfile::tempdir().unwrap();
        let book = |name: &str| {
            let path = dir.path().join(name);
            std::fs::create_dir(&path).unwrap();
            crypto::init_for_test(&path.to_string_lossy(), "口令");
            path.to_string_lossy().into_owned()
        };
        let (a, b) = (book("甲"), book("乙"));
        assert_eq!(crypto::export_key(&a, "不对").unwrap_err(), "wrong_secret");
        let (id, key) = crypto::export_key(&a, "口令").unwrap();
        system::save(&id, key.as_ref()).unwrap();

        let vault = Vault::default();
        let stored = system::load(&id).unwrap();
        crypto::unlock_with_key(&a, &id, &stored, &vault).unwrap();
        assert!(crypto::unlocked_for_test(&vault, &a) && !crypto::unlocked_for_test(&vault, &b));

        // 另一个笔记本有自己的密钥，没有打开过就取不到。
        let other = crypto::key_mark(b.as_ref()).unwrap();
        assert_ne!(other, id);
        assert_eq!(system::load(&other).unwrap_err(), GONE);
        // 两个笔记本的密钥编号都是 k1，拿错了也不能用来解锁，否则新加密的内容以后解不开。
        assert!(crypto::unlock_with_key(&b, &id, &stored, &vault).is_err());
        assert!(!crypto::unlocked_for_test(&vault, &b));
        forget(&id);
        assert_eq!(system::load(&id).unwrap_err(), GONE);
    }
}
