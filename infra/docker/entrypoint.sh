#!/bin/sh
set -eu
umask 077
mkdir -p "$HOME/.local/bin"
if [ ! -x "$VIRTUAL_ENV/bin/python" ]; then
  /usr/local/bin/python3 -m venv "$VIRTUAL_ENV"
fi
# Append image defaults after personal packages, including on existing volumes.
for office in /opt/workthink/office-env/lib/python*/site-packages; do
  site="$VIRTUAL_ENV/${office#/opt/workthink/office-env/}"
  defaults="$site/workthink-office.pth"
  [ -d "$office" ] && [ -d "$site" ] && [ -w "$site" ] && [ "$(realpath "$site")" = "$site" ] || continue
  [ ! -e "$defaults" ] && [ ! -L "$defaults" ] || continue
  (set -C; printf '%s\n' "$office" /opt/workthink/pdf-packages > "$defaults") || echo 'Skipping optional office packages' >&2
done
exec /usr/local/bin/node /opt/workthink/infra/docker/personal.mjs
