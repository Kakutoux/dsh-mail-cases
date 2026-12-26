#!/bin/sh
set -eu

DATA_DIR="${MAIL_DATA_DIR:-/app/data}"

mkdir -p "$DATA_DIR" "$DATA_DIR/files" "$DATA_DIR/wallpapers"

if [ "$(id -u)" = "0" ]; then
  chown -R node:node "$DATA_DIR"
  exec setpriv --reuid=node --regid=node --init-groups "$@"
fi

exec "$@"
