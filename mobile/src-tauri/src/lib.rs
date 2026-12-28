// Idea Note 移动端后端。encoding、crypto、tree 拷贝自电脑版（见 ../../PC来源.md），
// files 改自电脑版，其余是移动端自己的。shares 的记录格式和电脑版相同。

mod accounts;
mod app_lock;
mod assistant;
mod biometry;
mod books;
// 与电脑版保持一致，手机上暂时用不到的函数也留着。
#[allow(dead_code)]
mod crypto;
#[allow(dead_code)]
mod encoding;
mod edit_menu;
mod files;
mod git;
mod git_http;
mod http;
mod shares;
mod signature;
#[cfg(target_os = "ios")]
mod status_bar;
mod tokens;
#[allow(dead_code)]
mod tree;

use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_deep_link::DeepLinkExt;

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
        let handle = app.handle().clone();
        window.with_webview(move |webview| unsafe {
            status_bar::catch_taps(handle, &*webview.inner().cast());
            let webview = webview.inner().cast::<AnyObject>();
            edit_menu::ios::prepare(&*webview);
            let scroll_view: *mut AnyObject = msg_send![webview, scrollView];
            let _: () = msg_send![scroll_view, setContentInsetAdjustmentBehavior: NEVER];
        })?;
    }
    Ok(())
}

/// 在设置里选了浅色或深色时，状态栏的文字颜色跟着变。system 恢复跟随系统。
#[cfg(target_os = "ios")]
#[tauri::command]
fn set_theme(window: tauri::WebviewWindow, theme: &str) -> Result<(), String> {
    use objc2::{msg_send, runtime::AnyObject};

    // UIUserInterfaceStyle
    let style: isize = match theme {
        "light" => 1,
        "dark" => 2,
        _ => 0,
    };
    window
        .with_webview(move |webview| unsafe {
            let webview = webview.inner().cast::<AnyObject>();
            let window: *mut AnyObject = msg_send![webview, window];
            if !window.is_null() {
                let _: () = msg_send![window, setOverrideUserInterfaceStyle: style];
            }
        })
        .map_err(|e| e.to_string())
}

/// Android 的工程还没有生成，状态栏暂时跟随系统；在电脑上调试时窗口没有状态栏。
#[cfg(not(target_os = "ios"))]
#[tauri::command]
fn set_theme(theme: &str) {
    let _ = theme;
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 密钥到期由 Rust 自己计时，不依赖界面（和电脑版相同）。
    let vault = crypto::Vault::default();
    vault.start_expiry_watchdog();

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_deep_link::init())
        .manage(tree::NoteSearchState::default())
        .manage(encoding::EncodingState::default())
        .manage(vault)
        .manage(http::Requests::default())
        .setup(|app| {
            #[cfg(target_os = "ios")]
            fill_screen(app)?;
            // 从浏览器登录回来。应用可能在后台等着，也可能是被这个地址重新启动的。
            let handle = app.handle().clone();
            app.deep_link().on_open_url(move |event| accounts::opened(&handle, event.urls()));
            if let Some(urls) = app.deep_link().get_current().ok().flatten() {
                accounts::opened(app.handle(), urls);
            }
            accounts::resume(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            read_clipboard_text,
            set_theme,
            edit_menu::show_edit_menu,
            books::books_list,
            books::book_create,
            books::book_rename,
            books::book_remove,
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
            files::save_file_to_dir,
            files::create_file,
            files::create_folder,
            files::rename,
            files::move_path,
            files::delete,
            git::git_status,
            git::git_commit,
            git::git_fetch,
            git::git_merge,
            git::git_push,
            git::git_clone,
            git::git_attach,
            git::git_set_login,
            accounts::account_list,
            accounts::account_login,
            accounts::account_logout,
            accounts::account_repos,
            accounts::account_create_repo,
            accounts::github_choose_repos,
            accounts::github_enter_code,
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
            crypto::secret_decrypt,
            app_lock::app_lock_verify,
            biometry::biometry_kind,
            biometry::biometry_enable,
            biometry::biometry_disable,
            biometry::biometry_unlock,
            shares::share_load,
            shares::share_save,
            shares::share_bind,
            shares::share_moved,
            shares::share_resource_stat,
            shares::share_folder_scan,
            http::http_fetch,
            http::http_cancel,
            assistant::ai_models_load,
            assistant::ai_models_save,
            assistant::chats_load,
            assistant::chat_save,
            assistant::chat_delete,
            signature::signature_expires
        ])
        .run(tauri::generate_context!())
        .expect("启动移动端失败");
}
