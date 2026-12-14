#!/bin/sh
set -eu
umask 077
mkdir -p "$HOME/.local/bin"
if [ ! -x "$VIRTUAL_ENV/bin/python" ]; then
  /usr/local/bin/python3 -m venv "$VIRTUAL_ENV"
fi
exec /usr/local/bin/node /opt/workthink/infra/docker/personal.mjs
