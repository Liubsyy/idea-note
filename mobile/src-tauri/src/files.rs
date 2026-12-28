// Basic file CRUD for the workspace (read/write/create/rename/delete).
// 改自电脑版 files.rs：去掉桌面专用命令，写文件改为先写临时文件再替换。

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use tauri::State;

use crate::encoding::EncodingState;

/// Read a text file, decoding legacy charsets (GBK txt/log etc.) via
/// detection. The detected encoding is remembered so `write_file` can write
/// the same encoding back.
#[tauri::command]
pub fn read_file(path: String, state: State<EncodingState>) -> Result<String, String> {
    let bytes = fs::read(&path).map_err(|e| format!("read_file failed: {e}"))?;
    let (text, enc) =
        crate::encoding::decode(bytes).map_err(|e| format!("read_file failed: {e}"))?;
    state.remember(&path, enc);
    Ok(text)
}

/// Cheap change-detection probe: returns (modification time in ms since the
/// epoch, byte size). Lets the frontend tell whether an open file changed on
/// disk without reading its whole content back.
#[tauri::command]
pub fn file_stat(path: String) -> Result<(u64, u64), String> {
    let meta = fs::metadata(&path).map_err(|e| format!("file_stat failed: {e}"))?;
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    Ok((mtime, meta.len()))
}

/// Whether a path is a directory — lets the frontend tell folders apart from
/// files when the OS hands it bare paths (e.g. native drag-and-drop).
#[tauri::command]
pub fn is_dir(path: String) -> bool {
    Path::new(&path).is_dir()
}

/// 手机上应用随时可能被系统结束，直接覆盖写会留下半截文件。先写到同目录的临时
/// 文件，落盘后再替换，任何时刻磁盘上都是完整的旧内容或完整的新内容。
fn replace_file(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let target = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let dir = target.parent().unwrap_or_else(|| Path::new("."));
    let mut temp = tempfile::Builder::new().prefix(".ideanote-save-").tempfile_in(dir)?;
    temp.write_all(bytes)?;
    if let Ok(meta) = fs::metadata(&target) {
        fs::set_permissions(temp.path(), meta.permissions())?;
    }
    temp.as_file().sync_all()?;
    temp.persist(&target).map_err(|e| e.error)?;
    Ok(())
}

#[tauri::command]
pub fn write_file(
    path: String,
    content: String,
    state: State<EncodingState>,
) -> Result<(), String> {
    // Written in the encoding the file was read with (UTF-8 when unknown).
    let bytes = state.encode_for(&path, &content);
    replace_file(Path::new(&path), &bytes).map_err(|e| format!("write_file failed: {e}"))
}

/// Write raw bytes (e.g. a pasted image blob) into `dir/name`, creating the
/// directory if needed and suffixing the name on a clash. Returns the path
/// actually written so the caller can build the markdown link from it.
#[tauri::command]
pub fn write_binary_file(dir: String, name: String, data: Vec<u8>) -> Result<String, String> {
    let d = PathBuf::from(&dir);
    fs::create_dir_all(&d).map_err(|e| format!("create dir failed: {e}"))?;
    let dest = unique_dest(&d, &name);
    fs::write(&dest, &data).map_err(|e| format!("write_binary_file failed: {e}"))?;
    Ok(dest.to_string_lossy().to_string())
}

/// Copy an existing file `src` into `dir` under `name` (a clash gets a " 2"
/// suffix), creating the directory if needed. Returns the created path.
#[tauri::command]
pub fn save_file_to_dir(src: String, dir: String, name: String) -> Result<String, String> {
    let d = PathBuf::from(&dir);
    if !Path::new(&src).is_file() {
        return Err(format!("not found: {src}"));
    }
    fs::create_dir_all(&d).map_err(|e| format!("create dir failed: {e}"))?;
    let dest = unique_dest(&d, &name);
    fs::copy(&src, &dest).map_err(|e| format!("copy failed: {e}"))?;
    Ok(dest.to_string_lossy().to_string())
}

/// Join a directory and a (possibly extension-less) name into a `.md` path,
/// returning an error if the file already exists.
fn unique_md_path(dir: &str, name: &str) -> Result<PathBuf, String> {
    let mut file = PathBuf::from(dir).join(name);
    if file.extension().is_none() {
        file.set_extension("md");
    }
    if file.exists() {
        return Err(format!("already exists: {}", file.to_string_lossy()));
    }
    Ok(file)
}

#[tauri::command]
pub fn create_file(dir: String, name: String) -> Result<String, String> {
    let file = unique_md_path(&dir, &name)?;
    fs::write(&file, "").map_err(|e| format!("create_file failed: {e}"))?;
    Ok(file.to_string_lossy().to_string())
}

#[tauri::command]
pub fn create_folder(dir: String, name: String) -> Result<String, String> {
    let folder = PathBuf::from(&dir).join(&name);
    if folder.exists() {
        return Err(format!("already exists: {}", folder.to_string_lossy()));
    }
    fs::create_dir_all(&folder).map_err(|e| format!("create_folder failed: {e}"))?;
    Ok(folder.to_string_lossy().to_string())
}

#[tauri::command]
pub fn rename(
    path: String,
    new_name: String,
    state: State<EncodingState>,
) -> Result<String, String> {
    let src = PathBuf::from(&path);
    let parent = src
        .parent()
        .ok_or_else(|| "path has no parent".to_string())?;
    let mut dst = parent.join(&new_name);
    // Preserve the markdown extension for files when the user omits it.
    if !src.is_dir() && dst.extension().is_none() {
        dst.set_extension("md");
    }
    if dst.exists() {
        return Err(format!("already exists: {}", dst.to_string_lossy()));
    }
    fs::rename(&src, &dst).map_err(|e| format!("rename failed: {e}"))?;
    let dst = dst.to_string_lossy().to_string();
    state.rename(&path, &dst);
    Ok(dst)
}

/// Move `path` into `dest_dir`, keeping its original name. Returns the new path.
/// Guards against moving a node onto itself, into its current folder (no-op),
/// or into its own subtree (which would orphan/recurse a directory).
#[tauri::command]
pub fn move_path(
    path: String,
    dest_dir: String,
    state: State<EncodingState>,
) -> Result<String, String> {
    let src = PathBuf::from(&path);
    let dest = PathBuf::from(&dest_dir);
    if !src.exists() {
        return Err(format!("not found: {path}"));
    }
    if !dest.is_dir() {
        return Err(format!("not a folder: {dest_dir}"));
    }
    let name = src
        .file_name()
        .ok_or_else(|| "path has no name".to_string())?;
    // Already in the target folder → nothing to do.
    if src.parent() == Some(dest.as_path()) {
        return Err("already in this folder".to_string());
    }
    // Disallow moving a directory into itself or any of its descendants.
    if src.is_dir() && dest.starts_with(&src) {
        return Err("cannot move a folder into itself".to_string());
    }
    let dst = dest.join(name);
    if dst.exists() {
        return Err(format!("already exists: {}", dst.to_string_lossy()));
    }
    fs::rename(&src, &dst).map_err(|e| format!("move failed: {e}"))?;
    let dst = dst.to_string_lossy().to_string();
    state.rename(&path, &dst);
    Ok(dst)
}

// Deleting a folder recursively removes every entry inside it; on the main
// thread that freezes the UI for a large tree (and the AI's delete_file goes
// through here). spawn_blocking keeps the main thread responsive.
#[tauri::command]
pub async fn delete(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = PathBuf::from(&path);
        if p.is_dir() {
            fs::remove_dir_all(&p).map_err(|e| format!("delete failed: {e}"))
        } else {
            fs::remove_file(&p).map_err(|e| format!("delete failed: {e}"))
        }
    })
    .await
    .map_err(|e| format!("delete task failed: {e}"))?
}

/// `dir/name`, suffixing " 2", " 3", … before the extension when taken.
fn unique_dest(dir: &Path, name: &str) -> PathBuf {
    let dest = dir.join(name);
    if !dest.exists() {
        return dest;
    }
    let (stem, ext) = match name.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() => (s.to_string(), Some(e.to_string())),
        _ => (name.to_string(), None),
    };
    for i in 2.. {
        let candidate = match &ext {
            Some(e) => format!("{stem} {i}.{e}"),
            None => format!("{stem} {i}"),
        };
        let dest = dir.join(candidate);
        if !dest.exists() {
            return dest;
        }
    }
    unreachable!()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replacing_a_file_keeps_either_the_old_or_the_new_content() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("笔记.md");
        fs::write(&file, "旧内容").unwrap();
        replace_file(&file, "新内容".as_bytes()).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "新内容");
        // 没有留下临时文件。
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        // 目录不存在时报错，不会创建别的东西。
        assert!(replace_file(&dir.path().join("没有/笔记.md"), b"x").is_err());
    }

    #[test]
    fn a_clash_gets_a_numbered_name() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("图.png"), "").unwrap();
        assert_eq!(unique_dest(dir.path(), "图.png"), dir.path().join("图 2.png"));
    }

    #[test]
    fn a_copied_file_never_replaces_another_one() {
        let dir = tempfile::tempdir().unwrap();
        let path = |p: &str| dir.path().join(p).to_string_lossy().into_owned();
        fs::write(path("图.png"), "新").unwrap();
        let copy = || save_file_to_dir(path("图.png"), path("会议/图片"), "图.png".into());
        assert_eq!(copy().unwrap(), path("会议/图片/图.png"));
        assert_eq!(copy().unwrap(), path("会议/图片/图 2.png"));
        assert_eq!(fs::read_to_string(path("会议/图片/图.png")).unwrap(), "新");
        // 原文件不在时不建空文件夹。
        assert!(save_file_to_dir(path("没有.png"), path("空"), "没有.png".into()).is_err());
        assert!(!dir.path().join("空").exists());
    }
}
