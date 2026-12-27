// 装到自己手机上的应用有签名有效期（免费账号 7 天），过期就打不开。
// 签名文件随应用一起安装，每次重签都会更新，从里面读到期时间，显示在设置的“关于”里。

use std::path::Path;

/// 到期时间，UTC，形如 `2027-01-02T16:30:00Z`。
/// 模拟器、电脑、Android 和应用商店的版本没有这个文件，返回 None。
#[tauri::command]
pub fn signature_expires() -> Option<String> {
    let exe = std::env::current_exe().ok()?;
    read_expiry(exe.parent()?)
}

fn read_expiry(app_dir: &Path) -> Option<String> {
    let data = std::fs::read(app_dir.join("embedded.mobileprovision")).ok()?;
    expiry_in(&data)
}

/// 文件是一段签名数据，中间夹着明文 plist，不用解开签名就能找到日期。
fn expiry_in(data: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(data);
    let (_, rest) = text.split_once("<key>ExpirationDate</key>")?;
    let date = rest.trim_start().strip_prefix("<date>")?;
    Some(date.split_once("</date>")?.0.trim().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_expiry_between_binary_data() {
        let mut data = vec![0x30, 0x82, 0xff, 0x00, 0xfe];
        data.extend_from_slice(
            b"<plist><dict>\n\t<key>CreationDate</key>\n\t<date>2026-12-26T16:30:00Z</date>\n\
              \t<key>ExpirationDate</key>\n\t<date>2027-01-02T16:30:00Z</date>\n</dict></plist>",
        );
        data.extend_from_slice(&[0xa0, 0x82, 0xff]);
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("embedded.mobileprovision"), data).unwrap();
        assert_eq!(read_expiry(dir.path()).as_deref(), Some("2027-01-02T16:30:00Z"));
    }

    #[test]
    fn no_file_or_no_date_means_no_expiry() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(read_expiry(dir.path()), None);
        assert_eq!(expiry_in(b"<key>ExpirationDate</key><string>x</string>"), None);
        assert_eq!(expiry_in(b"<key>ExpirationDate</key><date>2027"), None);
    }
}
