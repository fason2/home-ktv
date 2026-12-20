#!/bin/bash
# Mac 用：double-click 開 KTV（第一次可能要右鍵 → 打開）
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "搵唔到 Node.js，請去 https://nodejs.org 裝 LTS 版"; read -r; exit 1
fi
[ -d node_modules ] || npm install || { read -r; exit 1; }
node server.js --open
