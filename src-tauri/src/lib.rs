// Idea Note - Rust backend commands for the file workspace.
// All file I/O goes through these commands so behavior is identical across
// desktop and (future) mobile targets. Each functional area lives in its own
// module; this file only declares them and assembles the Tauri builder.

mod ai_models;
mod app_data;
mod clipboard;
mod code_run;
mod crypto;
mod encoding;
mod files;
mod fix_path;
mod git;
mod html_preview;
#[cfg(target_os = "macos")]
mod menu;
mod open_with;
mod print;
mod proc;
mod project_tabs;
mod search;
mod share_associations;
mod sharing;
mod terminal;
mod tree;

use code_run::CodeRunState;
use crypto::Vault;
use open_with::PendingOpenFiles;
use project_tabs::ProjectTabs;
use terminal::TerminalState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Finder/desktop launches do not inherit the user's login-shell PATH on
    // macOS/Linux. Restore it before any command runners or terminals spawn.
    let _ = fix_path::fix();

    // Windows/Linux deliver an "Open With" launch as a file path in this
    // process's own argv. Seed the cold-start queue before the window loads;
    // macOS uses the "Opened" event instead (handled in the run loop below).
    let pending = PendingOpenFiles::default();
    #[cfg(any(target_os = "windows", target_os = "linux"))]
    {
        let args: Vec<String> = std::env::args().collect();
        let cwd = std::env::current_dir()
            .map(|dir| dir.to_string_lossy().into_owned())
            .unwrap_or_default();
        let _ = pending.queue_if_not_ready(&open_with::file_paths_from_args(&args, &cwd));
    }

    let builder = tauri::Builder::default();

    // The single-instance plugin must be registered first. When a second
    // "Open With" launch happens while the app runs (Windows/Linux spawn a new
    // process), it forwards that process's argv here, into the live instance.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
        use tauri::{Emitter, Manager};
        let paths = open_with::file_paths_from_args(&argv, &cwd);
        if paths.is_empty() {
            return;
        }
        if app.get_webview_window("main").is_some() {
            project_tabs::reveal(app, "main");
        }
        let queued = app
            .try_state::<PendingOpenFiles>()
            .is_some_and(|pending| pending.queue_if_not_ready(&paths));
        if !queued {
            let _ = app.emit("open-files", paths);
        }
    }));

    let builder = builder
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init());

    // macOS: free ⌘W from the native Close Window for the close-tab shortcut
    // (see menu.rs).
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(menu::build)
        .on_menu_event(menu::handle_event);

    // Persist and restore window size/position across launches (desktop only).
    // DECORATIONS is excluded: chrome is fixed per platform by the config
    // (Windows runs undecorated with custom controls), and a stale saved
    // `decorations: true` must not bring the native title bar back. VISIBLE is
    // excluded too: background project tabs are hidden windows, and one saved
    // hidden must not come back invisible on the next launch.
    #[cfg(desktop)]
    let builder = builder.plugin(
        tauri_plugin_window_state::Builder::default()
            .with_state_flags(
                tauri_plugin_window_state::StateFlags::all()
                    - tauri_plugin_window_state::StateFlags::DECORATIONS
                    - tauri_plugin_window_state::StateFlags::VISIBLE,
            )
            .build(),
    );

    // Windows: tao can seed dev windows with a too-small icon, and Explorer may
    // cache it before the app finishes loading. Hand every window both the
    // taskbar-size and caption-size icons as its page loads (covers the initial
    // window plus later "main-N" and "settings" windows; re-runs on navigation,
    // which is harmless).
    #[cfg(target_os = "windows")]
    let builder = builder.on_page_load(|webview, _payload| {
        set_big_window_icon(&webview.window());
    });

    // The MK lifetime is enforced inside Rust, independently of renderer
    // timers. One sleeping worker wakes only when a deadline changes or the
    // next workspace key actually expires.
    let vault = Vault::default();
    vault.start_expiry_watchdog();

    builder
        .manage(html_preview::PreviewState::default())
        .register_asynchronous_uri_scheme_protocol("note-preview", |context, request, responder| {
            use tauri::Manager;
            let state = context.app_handle().state::<html_preview::PreviewState>().inner().clone();
            let owner = context.webview_label().to_owned();
            std::thread::spawn(move || responder.respond(state.respond(&owner, request)));
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                use tauri::Manager;
                window.state::<html_preview::PreviewState>().remove_owner(window.label());
                // A hidden clipboard must not keep the app alive after the last editor exits.
                if project_tabs::is_project_window(window.label()) {
                    let windows = window.app_handle().webview_windows();
                    if !windows.keys().any(|label| {
                        label != window.label() && project_tabs::is_project_window(label)
                    }) {
                        if let Some(clipboard) = windows.get("clipboard") {
                            let _ = clipboard.close();
                        }
                    }
                }
            }
            project_tabs::on_window_event(window, event);
        })
        .manage(ProjectTabs::default())
        .manage(TerminalState::default())
        .manage(CodeRunState::default())
        .manage(tree::NoteSearchState::default())
        .manage(encoding::EncodingState::default())
        .manage(vault)
        .manage(pending)
        .invoke_handler(tauri::generate_handler![
            html_preview::create_preview_session,
            html_preview::close_preview_session,
            open_with::take_pending_open_files,
            project_tabs::project_tabs_register,
            project_tabs::project_tabs_update,
            project_tabs::project_tabs_activate,
            project_tabs::project_tabs_detach,
            project_tabs::project_tabs_move,
            project_tabs::project_tabs_drop,
            project_tabs::project_tabs_hover,
            project_tabs::project_tabs_merge_all,
            project_tabs::project_tabs_find,
            project_tabs::project_tabs_snapshot,
            project_tabs::project_tabs_session,
            tree::list_dir,
            tree::list_directory,
            tree::list_notes_index,
            tree::note_excerpt,
            tree::search_notes,
            tree::prepare_note_search,
            tree::cancel_note_search,
            search::global_search,
            search::global_search_stream,
            search::stop_global_search,
            sharing::share_config_load,
            sharing::share_config_save,
            sharing::share_association_set,
            sharing::share_associations_remap,
            sharing::share_resource_stat,
            sharing::share_resource_read,
            sharing::share_folder_scan,
            files::read_file,
            files::file_stat,
            files::is_dir,
            files::write_file,
            files::write_binary_file,
            files::save_file_to_dir,
            files::create_file,
            files::create_raw_file,
            files::create_folder,
            files::rename,
            files::move_path,
            files::delete,
            files::show_file_info,
            clipboard::copy_files_to_clipboard,
            clipboard::copy_image_to_clipboard,
            clipboard::has_clipboard_image,
            clipboard::paste_from_clipboard,
            clipboard::list_paste_conflicts,
            clipboard::list_clipboard_files,
            clipboard::save_clipboard_image_to_dir,
            clipboard::read_clipboard_text,
            ai_models::ai_models_load,
            ai_models::ai_models_save,
            app_data::chat_sessions_load,
            app_data::chat_sessions_save,
            app_data::chat_sessions_index_save,
            app_data::chat_session_save,
            app_data::chat_session_delete,
            app_data::sync_config_load,
            app_data::sync_config_save,
            app_data::git_proxy_load,
            app_data::git_proxy_save,
            app_data::code_runners_load,
            app_data::code_runners_save,
            git::git_run,
            git::git_run_with_credential,
            git::git_credential_approve,
            print::print_page,
            print::export_pdf,
            terminal::term_open,
            terminal::term_write,
            terminal::term_resize,
            terminal::term_close,
            code_run::code_run_start,
            code_run::code_run_stop,
            code_run::code_run_snippet_path,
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
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            // Quitting tears windows down one by one; keep the saved project
            // tabs as they were instead of shrinking them with each close.
            if matches!(event, tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit) {
                use tauri::Manager;
                app_handle.state::<ProjectTabs>().set_exiting();
            }
            // Dock click while every project window is hidden or closed.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { has_visible_windows: false, .. } = event {
                project_tabs::reopen(app_handle);
            }
            // macOS "Open With" / file-association launches arrive as Apple
            // "Opened" events. Forward the file paths to the frontend; if no
            // window exists yet (the app was launched *to* open the file),
            // stash them for the frontend to drain once it loads.
            #[cfg(any(target_os = "macos", target_os = "ios"))]
            if let tauri::RunEvent::Opened { urls } = event {
                use tauri::{Emitter, Manager};
                let paths: Vec<String> = urls
                    .iter()
                    .filter_map(|url| url.to_file_path().ok())
                    .map(|path| path.to_string_lossy().into_owned())
                    .collect();
                if paths.is_empty() {
                    return;
                }
                // Queue during a cold start (frontend not ready); otherwise hand
                // the paths to the running frontend live.
                let queued = app_handle
                    .try_state::<PendingOpenFiles>()
                    .is_some_and(|pending| pending.queue_if_not_ready(&paths));
                if !queued {
                    // The file opens in the primary window, which may be a
                    // background project tab: bring it to the front first.
                    if app_handle.get_webview_window("main").is_some() {
                        project_tabs::reveal(app_handle, "main");
                    }
                    let _ = app_handle.emit("open-files", paths);
                }
            }
            // Silence the unused-variable warning on platforms without `Opened`.
            #[cfg(not(any(target_os = "macos", target_os = "ios")))]
            {
                let _ = (app_handle, event);
            }
        });
}

/// Give a window the taskbar-size and caption-size icons from the exe resource.
///
/// The exe carries the full multi-size .ico (embedded by tauri-build). Pull the
/// standard big/small icons from its first icon group and hand both to the
/// window so Explorer does not cache an upscaled small fallback. The extracted
/// HICONs are intentionally never destroyed: the window keeps using them for
/// its whole lifetime.
#[cfg(target_os = "windows")]
fn set_big_window_icon<R: tauri::Runtime>(window: &tauri::Window<R>) {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{LPARAM, WPARAM};
    use windows::Win32::UI::Shell::ExtractIconExW;
    use windows::Win32::UI::WindowsAndMessaging::{
        SendMessageW, HICON, ICON_BIG, ICON_SMALL, WM_SETICON,
    };

    let Ok(hwnd) = window.hwnd() else { return };
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let path: Vec<u16> = exe.as_os_str().encode_wide().chain([0]).collect();
    let mut big = HICON::default();
    let mut small = HICON::default();
    unsafe {
        ExtractIconExW(
            PCWSTR(path.as_ptr()),
            0,
            Some(&mut big),
            Some(&mut small),
            1,
        );
        if !big.is_invalid() {
            SendMessageW(
                hwnd,
                WM_SETICON,
                Some(WPARAM(ICON_BIG as usize)),
                Some(LPARAM(big.0 as isize)),
            );
        }
        if !small.is_invalid() {
            SendMessageW(
                hwnd,
                WM_SETICON,
                Some(WPARAM(ICON_SMALL as usize)),
                Some(LPARAM(small.0 as isize)),
            );
        }
    }
}
