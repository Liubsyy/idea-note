// 访问令牌。只放在系统钥匙串里，不写进笔记本，也不写进 .git/config。
//
// Android 的 Keystore 要通过 Kotlin 插件才能用，还没有接；在那之前令牌只留在内存里，
// 应用重开后要重新填，不会明文落盘。

pub use store::{delete, load, save};

#[cfg(all(target_vendor = "apple", not(test)))]
mod store {
    use security_framework::passwords::{delete_generic_password, get_generic_password, set_generic_password};

    const SERVICE: &str = "com.liubs.ideanote.mobile.git";
    const NOT_FOUND: i32 = -25300;

    pub fn save(account: &str, token: &str) -> Result<(), String> {
        set_generic_password(SERVICE, account, token.as_bytes()).map_err(|e| format!("令牌存不进系统钥匙串：{e}"))
    }

    pub fn load(account: &str) -> Result<Option<String>, String> {
        match get_generic_password(SERVICE, account) {
            Ok(bytes) => Ok(String::from_utf8(bytes).ok()),
            Err(e) if e.code() == NOT_FOUND => Ok(None),
            Err(e) => Err(format!("读不了系统钥匙串：{e}")),
        }
    }

    pub fn delete(account: &str) -> Result<(), String> {
        match delete_generic_password(SERVICE, account) {
            Err(e) if e.code() != NOT_FOUND => Err(format!("改不了系统钥匙串：{e}")),
            _ => Ok(()),
        }
    }
}

// 测试也用这一份，不碰本机的钥匙串。
#[cfg(any(not(target_vendor = "apple"), test))]
mod store {
    use std::collections::HashMap;
    use std::sync::Mutex;

    static TOKENS: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

    pub fn save(account: &str, token: &str) -> Result<(), String> {
        TOKENS.lock().unwrap().get_or_insert_default().insert(account.into(), token.into());
        Ok(())
    }

    pub fn load(account: &str) -> Result<Option<String>, String> {
        Ok(TOKENS.lock().unwrap().as_ref().and_then(|t| t.get(account).cloned()))
    }

    pub fn delete(account: &str) -> Result<(), String> {
        TOKENS.lock().unwrap().as_mut().map(|t| t.remove(account));
        Ok(())
    }
}
