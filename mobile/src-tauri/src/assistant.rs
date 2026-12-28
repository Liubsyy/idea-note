// 助手的模型配置和对话记录，只存在这台手机上。密钥放在系统钥匙串里，不写进配置文件。

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::git::{blocking, Result};
use crate::shares::write_json;
use crate::tokens;

fn data(app: &AppHandle, name: &str) -> Result<PathBuf> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join(name))
}

fn account(model: &Value) -> Option<String> {
    model["id"].as_str().map(|id| format!("ai-model:{id}"))
}

fn read_models(path: &Path) -> Vec<Value> {
    fs::read_to_string(path).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
}

fn load_models(path: &Path) -> Result<Vec<Value>> {
    let mut models = read_models(path);
    for model in &mut models {
        if let Some(account) = account(model) {
            model["apiKey"] = tokens::load(&account)?.unwrap_or_default().into();
        }
    }
    Ok(models)
}

fn save_models(path: &Path, mut models: Vec<Value>) -> Result<()> {
    for old in read_models(path) {
        if !models.iter().any(|m| m["id"] == old["id"]) {
            account(&old).map_or(Ok(()), |a| tokens::delete(&a))?;
        }
    }
    for model in &mut models {
        let account = account(model).ok_or("模型配置不完整")?;
        match model["apiKey"].as_str().unwrap_or("") {
            "" => tokens::delete(&account)?,
            key => tokens::save(&account, key)?,
        }
        model["apiKey"] = "".into();
    }
    write_json(path, &json!(models))
}

#[tauri::command]
pub async fn ai_models_load(app: AppHandle) -> Result<Vec<Value>> {
    blocking(move || load_models(&data(&app, "ai-models.json")?)).await
}

#[tauri::command]
pub async fn ai_models_save(app: AppHandle, models: Vec<Value>) -> Result<()> {
    blocking(move || save_models(&data(&app, "ai-models.json")?, models)).await
}

/// 每次对话一个文件，几个对话同时进行也不会互相覆盖。
fn chat_file(dir: &Path, id: &str) -> Result<PathBuf> {
    let ok = !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
    ok.then(|| dir.join(format!("{id}.json"))).ok_or_else(|| "对话的编号不对".into())
}

/// 读不懂的跳过，不影响其他对话。
#[tauri::command]
pub async fn chats_load(app: AppHandle) -> Result<Vec<Value>> {
    blocking(move || {
        let files = fs::read_dir(data(&app, "chats")?).into_iter().flatten().flatten();
        Ok(files.filter(|f| f.path().extension().is_some_and(|e| e == "json"))
            .filter_map(|f| serde_json::from_str(&fs::read_to_string(f.path()).ok()?).ok())
            .collect())
    })
    .await
}

#[tauri::command]
pub async fn chat_save(app: AppHandle, id: String, chat: Value) -> Result<()> {
    blocking(move || write_json(&chat_file(&data(&app, "chats")?, &id)?, &chat)).await
}

#[tauri::command]
pub async fn chat_delete(app: AppHandle, id: String) -> Result<()> {
    blocking(move || {
        let _ = fs::remove_file(chat_file(&data(&app, "chats")?, &id)?);
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_stay_out_of_the_file_and_go_away_with_the_model() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("ai-models.json");
        let model = |id: &str| json!({ "id": id, "label": id, "apiKey": format!("sk-{id}") });
        save_models(&path, vec![model("assistant-a"), model("assistant-b")]).unwrap();
        assert!(!fs::read_to_string(&path).unwrap().contains("sk-"));
        assert_eq!(load_models(&path).unwrap()[1]["apiKey"], "sk-assistant-b");
        save_models(&path, vec![model("assistant-a")]).unwrap();
        assert_eq!(tokens::load("ai-model:assistant-b").unwrap(), None);
        assert_eq!(load_models(&path).unwrap().len(), 1);
    }

    #[test]
    fn chat_ids_cannot_leave_the_folder() {
        for bad in ["", "../a", "a/b", "a.b"] {
            assert!(chat_file(Path::new("/x"), bad).is_err());
        }
        assert!(chat_file(Path::new("/x"), "0f-A1").is_ok());
    }
}
