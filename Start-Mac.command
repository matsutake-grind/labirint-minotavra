#!/bin/bash
set -eu
cd "$(dirname "$0")"
BIN="$(command -v node || true)"
RUNTIME="$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node"
if [ -x "$RUNTIME" ]; then BIN="$RUNTIME"; fi
if [ -z "$BIN" ] || ! "$BIN" -e 'process.exit(Number(process.versions.node.split(".")[0])>=24?0:1)'; then
  echo 'Для запуска установи Node.js 24 LTS или новее с nodejs.org.'
  exit 1
fi
echo 'Открой ссылку из следующей строки в браузере. Для остановки нажми Ctrl+C.'
export VK_MODE=demo
exec "$BIN" server/app.mjs
