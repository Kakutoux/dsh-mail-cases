#!/bin/sh
set -eu

DATA_DIR="${MAIL_DATA_DIR:-/app/data}"

mkdir -p "$DATA_DIR" "$DATA_DIR/files"

if [ "$(id -u)" = "0" ]; then
  NODE_UID="$(id -u node)"
  # 仅在卷根目录属主不是 node 时执行递归 chown，避免海量附件导致容器重启卡顿
  if [ "$(stat -c '%u' "$DATA_DIR" 2>/dev/null || echo 0)" != "$NODE_UID" ]; then
    chown -R node:node "$DATA_DIR"
  fi
  exec setpriv --reuid=node --regid=node --init-groups "$@"
fi

exec "$@"
