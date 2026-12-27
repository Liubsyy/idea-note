#!/bin/bash
# 打包正式版并安装到 iPhone：npm run iphone
# 团队 ID 和手机自动识别；有多台手机时用 IPHONE="手机名称" 指定，有多个团队时用 APPLE_DEVELOPMENT_TEAM 指定。
set -euo pipefail
cd "$(dirname "$0")/.."

GEN=src-tauri/gen/apple
APP="$GEN/build/idea-note-mobile_iOS.xcarchive/Products/Applications/Idea Note.app"
BUNDLE=com.liubs.ideanote.mobile
PROFILES="$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"
RESIGN="$HOME/Library/Application Support/idea-note-resign/unsigned/Payload/Idea Note.app"
TMP=$(mktemp -d)
installed=
ticker=

die() { echo "✗ $*" >&2; exit 1; }
step() { echo "▸ $*"; }
# 打包时每秒显示用时和正在做的事；Xcode 不输出 Rust 的编译过程，所以从进程里看
progress() {
  local begin=$SECONDS last= seen= jobs crate count now t
  while sleep 1; do
    jobs=$(ps -Axo command | grep -F "$PWD/src-tauri/" | grep -v grep || true)
    crate=$(sed -nE 's/.*rustc --crate-name ([^ ]+).*/\1/p' <<<"$jobs" | tail -1)
    if [ -n "$crate" ]; then
      seen=1
      count=$(find src-tauri/target/aarch64-apple-ios/release/deps -name '*.rlib' -newer "$TMP/begin" 2>/dev/null | wc -l | tr -d ' ')
      if [ "$crate" = idea_note_mobile_lib ]; then now="编译 Idea Note（约一分钟）"
      else now="编译依赖（已完成 $count 个）：$crate"; fi
    elif grep -q "swift-build" <<<"$jobs"; then now="编译 Swift 组件（要从 GitHub 下载依赖）"
    elif ! grep -q "built in" "$TMP/build.log" 2>/dev/null; then now="打包前端"
    elif [ -z "$seen" ]; then now="准备编译"
    else now="归档、签名和导出"; fi
    t=$((SECONDS - begin))
    if [ -t 1 ]; then printf '\r\033[K  %d:%02d  %s' $((t / 60)) $((t % 60)) "$now"
    elif [ "${now%%（*}" != "$last" ]; then printf '  %d:%02d  %s\n' $((t / 60)) $((t % 60)) "${now%%（*}"; fi
    last=${now%%（*}
  done
}
stop_progress() {
  [ -n "$ticker" ] || return 0
  kill "$ticker" 2>/dev/null || true
  wait "$ticker" 2>/dev/null || true
  ticker=
  if [ -t 1 ]; then printf '\r\033[K'; fi
}
cleanup() {
  stop_progress
  # 恢复模拟器用的工程设置
  if [ -f "$TMP/project.yml" ]; then
    cp "$TMP/project.yml" "$GEN/project.yml"
    (cd "$GEN" && xcodegen --quiet) || true
  fi
  # 没装成功就放回旧签名
  if [ -z "$installed" ]; then
    for f in "$TMP"/*.mobileprovision; do [ -f "$f" ] && mv -n "$f" "$PROFILES/"; done
  fi
  rm -rf "$TMP"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

if pgrep -f "tauri ios dev" >/dev/null; then die "模拟器调试（tauri ios dev）正在运行，先停掉再打包"; fi

step "检查签名证书"
TEAM=${APPLE_DEVELOPMENT_TEAM:-$(security find-certificate -c "Apple Development" -p 2>/dev/null \
  | openssl x509 -noout -subject 2>/dev/null | sed -nE 's/.*OU ?= ?([A-Z0-9]{10}).*/\1/p')}
[ -n "$TEAM" ] || die "没有签名证书。在 Xcode → Settings → Accounts 登录 Apple ID，再用 Manage Certificates 创建 Apple Development 证书"

step "连接手机"
xcrun devicectl list devices --json-output "$TMP/devices.json" >/dev/null 2>&1 || true
DEVICE=$(node -e '
  const all = JSON.parse(require("fs").readFileSync(process.argv[1])).result.devices
    .filter((d) => d.hardwareProperties?.platform === "iOS" && d.connectionProperties?.pairingState === "paired")
    .filter((d) => !process.env.IPHONE || d.deviceProperties?.name === process.env.IPHONE);
  const near = all.filter((d) => d.connectionProperties.tunnelState !== "unavailable");
  const list = near.length ? near : all;
  if (list.length > 1) console.error("找到多台手机：" + list.map((d) => d.deviceProperties.name).join("、"));
  if (list.length === 1) console.log(list[0].identifier);
' "$TMP/devices.json") || true
[ -n "$DEVICE" ] || die "没有确定要用的手机。用数据线连上并解锁；有多台时加上 IPHONE=\"手机名称\""
# 先确认真能连上，免得编译完才发现装不了
xcrun devicectl device info apps --device "$DEVICE" --timeout 30 >/dev/null 2>&1 \
  || die "连不上手机。用数据线连上、解锁，并确认已打开开发者模式"

if [ ! -d "$GEN" ]; then
  step "生成 iOS 工程"
  npm run tauri ios init -- --ci
fi
cp src-tauri/icons/ios/*.png "$GEN/Assets.xcassets/AppIcon.appiconset/"
# 同步功能里的 libgit2 要用这两个系统库，Tauri 生成的工程没有链接；模拟器也需要，所以补上后不恢复
if ! grep -q "sdk: libz.tbd" "$GEN/project.yml"; then
  sed -i '' 's/^\( *\)- sdk: UIKit\.framework$/&\
\1- sdk: libz.tbd\
\1- sdk: libiconv.tbd/' "$GEN/project.yml"
  grep -q "sdk: libz.tbd" "$GEN/project.yml" || die "没能给 iOS 工程加上 libz 和 libiconv，检查 mobile/$GEN/project.yml"
  (cd "$GEN" && xcodegen --quiet)
fi
if grep -q "SUPPORTED_PLATFORMS: iphonesimulator" "$GEN/project.yml"; then
  cp "$GEN/project.yml" "$TMP/project.yml"
  sed -i '' '/SUPPORTED_PLATFORMS: iphonesimulator/d' "$GEN/project.yml"
  (cd "$GEN" && xcodegen --quiet)
fi

# 移开旧签名，Xcode 才会申请新的，免费账号每次都能重新得到 7 天
for f in "$PROFILES"/*.mobileprovision; do
  [ -f "$f" ] && security cms -D -i "$f" 2>/dev/null | grep -q "<string>$TEAM.$BUNDLE</string>" && mv "$f" "$TMP/"
done || true

step "打包（第一次要编译几分钟）"
rm -rf "$APP"
touch "$TMP/begin"
progress &
ticker=$!
APPLE_DEVELOPMENT_TEAM="$TEAM" npm run tauri ios build -- --export-method debugging --ci >"$TMP/build.log" 2>&1 || {
  stop_progress
  cp "$TMP/build.log" "$GEN/build-iphone.log"
  grep -E "error(\[|:)|\*\* .*FAILED" "$TMP/build.log" | tail -8 >&2 || true
  die "打包失败，完整日志在 mobile/$GEN/build-iphone.log"
}
stop_progress
[ -d "$APP" ] || die "没有找到打包结果"

step "安装到手机"
xcrun devicectl device install app --device "$DEVICE" "$APP" >"$TMP/install.log" 2>&1 \
  || { tail -5 "$TMP/install.log" >&2; die "安装失败，确认手机已连接并解锁后重试"; }
installed=1

# 本机设过自动续签的话，把新版也给它，免得续签时换回旧版
[ -d "$RESIGN" ] && rsync -a --delete "$APP/" "$RESIGN/"

expires=$(security cms -D -i "$APP/embedded.mobileprovision" 2>/dev/null | plutil -extract ExpirationDate raw -)
echo "✓ 已安装，签名有效到 $(date -r "$(date -ju -f %FT%TZ "$expires" +%s)" '+%Y-%m-%d %H:%M')"
echo "  第一次安装时，要在手机的“设置 → 通用 → VPN 与设备管理”里信任证书"
