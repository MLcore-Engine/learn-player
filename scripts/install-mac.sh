#!/usr/bin/env bash
# Install the locally built LEP macOS app, replacing an older installation.
#
# Usage:
#   ./scripts/install-mac.sh                    # newest dist/*.dmg, install + launch
#   ./scripts/install-mac.sh dist/LEP.dmg        # explicit DMG
#   ./scripts/install-mac.sh --no-launch         # install without launching
#   ./scripts/install-mac.sh --build             # build a fresh DMG first
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DMG=""
BUILD=0
LAUNCH=1

while [[ $# -gt 0 ]]; do
  case "$1" in
    --build) BUILD=1; shift ;;
    --no-launch) LAUNCH=0; shift ;;
    -h|--help)
      grep '^#' "$0" | sed 's/^# \{0,1\}//'
      exit 0 ;;
    -*) echo "未知参数: $1" >&2; exit 2 ;;
    *) DMG="$1"; shift ;;
  esac
done

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "此脚本仅支持 macOS。" >&2
  exit 1
fi
if [[ "$(uname -m)" != "arm64" ]]; then
  echo "当前只构建了 Apple Silicon (arm64) 安装包。" >&2
  exit 1
fi

cd "$ROOT"
if [[ "$BUILD" == 1 ]]; then
  npm run package -- --mac
fi

if [[ -z "$DMG" ]]; then
  # Prefer the newest DMG by modification time, not lexicographic version order.
  DMG="$(find "$ROOT/dist" -maxdepth 1 -type f -name 'LEP-*-arm64.dmg' -print0 2>/dev/null \
    | xargs -0 -r stat -f '%m %N' | sort -nr | head -1 | cut -d' ' -f2-)"
fi
if [[ -z "$DMG" || ! -f "$DMG" ]]; then
  echo "找不到 DMG。请先运行 npm run package -- --mac，或显式传入 DMG 路径。" >&2
  exit 1
fi
DMG="$(cd "$(dirname "$DMG")" && pwd)/$(basename "$DMG")"

echo "==> 校验安装包: $DMG"
hdiutil verify "$DMG" >/dev/null

APP_SOURCE="$ROOT/dist/mac-arm64/LEP.app"
APP_TARGET="/Applications/LEP.app"
if [[ ! -d "$APP_SOURCE" ]]; then
  echo "找不到已解包应用: $APP_SOURCE" >&2
  exit 1
fi

# Quit gracefully; never kill unrelated processes.
if [[ -d "$APP_TARGET" ]]; then
  echo "==> 关闭正在运行的 LEP"
  osascript -e 'tell application "LEP" to quit' >/dev/null 2>&1 || true
  for _ in {1..20}; do
    pgrep -f '^/Applications/LEP\.app/Contents/MacOS/LEP' >/dev/null || break
    sleep 0.25
  done
  if pgrep -f '^/Applications/LEP\.app/Contents/MacOS/LEP' >/dev/null; then
    echo "LEP 仍在运行，请手动退出后重试。" >&2
    exit 1
  fi
fi

USE_SUDO=0
if [[ ! -w /Applications ]]; then
  echo "==> 需要管理员权限写入 /Applications"
  USE_SUDO=1
fi
# macOS ships Bash 3.2: expanding an empty array under `set -u` fails.
run_privileged() {
  if [[ "$USE_SUDO" == 1 ]]; then
    sudo "$@"
  else
    "$@"
  fi
}

MOUNT_POINT="$(mktemp -d "${TMPDIR:-/tmp}/lep-install.XXXXXX")"
BACKUP=""
cleanup() {
  if [[ -n "${MOUNT_POINT:-}" && -d "$MOUNT_POINT" ]]; then
    hdiutil detach "$MOUNT_POINT" >/dev/null 2>&1 || true
    rmdir "$MOUNT_POINT" 2>/dev/null || true
  fi
}
trap cleanup EXIT

echo "==> 挂载 DMG"
hdiutil attach "$DMG" -nobrowse -readonly -mountpoint "$MOUNT_POINT" >/dev/null
MOUNTED_APP="$MOUNT_POINT/LEP.app"
if [[ ! -d "$MOUNTED_APP" ]]; then
  echo "DMG 中没有 LEP.app。" >&2
  exit 1
fi

echo "==> 替换旧版本并安装新版本"
if [[ -d "$APP_TARGET" ]]; then
  BACKUP="${APP_TARGET}.backup-$(date +%Y%m%d-%H%M%S)"
  run_privileged mv "$APP_TARGET" "$BACKUP"
fi
if ! run_privileged ditto "$MOUNTED_APP" "$APP_TARGET"; then
  echo "安装失败，正在回滚。" >&2
  run_privileged rm -rf "$APP_TARGET"
  if [[ -n "$BACKUP" && -d "$BACKUP" ]]; then
    run_privileged mv "$BACKUP" "$APP_TARGET"
  fi
  exit 1
fi

# Local builds are unsigned. Remove quarantine only from the app we just installed.
echo "==> 移除新应用的隔离属性（仅限本次安装的 LEP.app）"
run_privileged xattr -dr com.apple.quarantine "$APP_TARGET" 2>/dev/null || true

echo "==> 安装完成: $APP_TARGET"
if [[ -n "$BACKUP" && -d "$BACKUP" ]]; then
  run_privileged rm -rf "$BACKUP"
  echo "    已清理旧版本"
fi

if [[ "$LAUNCH" == 1 ]]; then
  echo "==> 启动 LEP"
  open "$APP_TARGET"
else
  echo "==> 已跳过自动启动 (--no-launch)"
fi
