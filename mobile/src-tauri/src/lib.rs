// Idea Note 移动端后端。encoding、crypto、tree 拷贝自电脑版（见 ../../PC来源.md），
// files 改自电脑版，books 是移动端自己的。

mod books;
// 与电脑版保持一致，手机上暂时用不到的函数也留着。
#[allow(dead_code)]
mod crypto;
#[allow(dead_code)]
mod encoding;
mod files;
#[allow(dead_code)]
mod tree;

use tauri_plugin_clipboard_manager::ClipboardExt;

/// WKWebView 不能可靠地读剪贴板，由系统接口代读。
#[tauri::command]
fn read_clipboard_text(app: tauri::AppHandle) -> Result<String, String> {
    app.clipboard().read_text().map_err(|e| e.to_string())
}

/// iOS 默认会从网页可见区域里扣掉状态栏和底部横条，而样式里已经用
/// env(safe-area-inset-*) 留过一次，底部就会空出一截。关掉系统的这次调整，网页铺满整屏。
#[cfg(target_os = "ios")]
fn fill_screen(app: &tauri::App) -> tauri::Result<()> {
    use objc2::{msg_send, runtime::AnyObject};
    use tauri::Manager;

    /// UIScrollViewContentInsetAdjustmentBehavior.never
    const NEVER: isize = 2;

    for window in app.webview_windows().into_values() {
        window.with_webview(|webview| unsafe {
            let webview = webview.inner().cast::<AnyObject>();
            let scroll_view: *mut AnyObject = msg_send![webview, scrollView];
            let _: () = msg_send![scroll_view, setContentInsetAdjustmentBehavior: NEVER];
        })?;
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 密钥到期由 Rust 自己计时，不依赖界面（和电脑版相同）。
    let vault = crypto::Vault::default();
    vault.start_expiry_watchdog();

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(tree::NoteSearchState::default())
        .manage(encoding::EncodingState::default())
        .manage(vault)
        .setup(|_app| {
            #[cfg(target_os = "ios")]
            fill_screen(_app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            read_clipboard_text,
            books::books_list,
            books::book_create,
            books::browse,
            books::book_overview,
            books::list_folders,
            tree::search_notes,
            tree::prepare_note_search,
            tree::cancel_note_search,
            files::read_file,
            files::file_stat,
            files::is_dir,
            files::write_file,
            files::write_binary_file,
            files::create_file,
            files::create_folder,
            files::rename,
            files::move_path,
            files::delete,
            crypto::vault_status,
            crypto::vault_init,
            crypto::vault_unlock,
            crypto::vault_lock,
            crypto::vault_set_ttl,
            crypto::vault_change_password,
            crypto::vault_regenerate_recovery,
            crypto::vault_rotate_master_key,
            crypto::secret_encrypt,
            crypto::secret_encrypt_batch,
            crypto::secret_decrypt
        ])
        .run(tauri::generate_context!())
        .expect("启动移动端失败");
}
