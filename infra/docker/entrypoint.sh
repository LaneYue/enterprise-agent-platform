#!/bin/sh
set -eu
umask 077
# DSH probes and starts the sandbox runner through PATH. Only the tool's
# shell should search the employee's writable bin directories first.
if [ "${WORKTHINK_MANAGED:-}" = 1 ]; then
  export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
  export BASH_ENV=/opt/workthink/infra/docker/managed-shell.sh
  # Before any browser connects, a scheduled Shell cannot create this directory.
  if [ ! -e "$HOME/.tmeet" ] && [ ! -L "$HOME/.tmeet" ]; then
    mkdir -m 0700 "$HOME/.tmeet" || echo 'Skipping unavailable personal tmeet directory' >&2
  fi
else
  mkdir -p "$HOME/.local/bin"
fi
if [ "${WORKTHINK_MANAGED:-}" = 1 ] && { [ -L "$VIRTUAL_ENV" ] || { [ -e "$VIRTUAL_ENV" ] && [ ! -d "$VIRTUAL_ENV" ]; }; }; then
  echo 'Skipping invalid personal Python directory' >&2
elif [ ! -x "$VIRTUAL_ENV/bin/python" ]; then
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
