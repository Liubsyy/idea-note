use std::path::Path;

fn main() {
    // 登录配置不进仓库，但编译时要打包进应用；还没有时用空的示例生成一份，只是不出现平台登录。
    if !Path::new("login.json").exists() {
        std::fs::copy("login.example.json", "login.json").expect("生成 login.json 失败");
    }
    println!("cargo:rerun-if-changed=login.json");
    tauri_build::build()
}
