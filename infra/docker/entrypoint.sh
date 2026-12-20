#!/bin/sh
set -eu
umask 077
mkdir -p "$HOME/.local/bin"
if [ ! -x "$VIRTUAL_ENV/bin/python" ]; then
  /usr/local/bin/python3 -m venv "$VIRTUAL_ENV"
fi
# Append image defaults after personal packages, including on existing volumes.
defaults="$VIRTUAL_ENV/lib/python3.12/site-packages/workthink-office.pth"
if [ ! -e "$defaults" ] && [ ! -L "$defaults" ]; then
  printf '%s\n' /opt/workthink/office-env/lib/python3.12/site-packages /opt/workthink/pdf-packages > "$defaults"
fi
exec /usr/local/bin/node /opt/workthink/infra/docker/personal.mjs
