# Loaded by the native non-interactive Bash tool after sandbox setup.
if [ "${DSH_SHELL:-}" = 1 ]; then
  unset BASH_ENV
  if [ -n "${DSH_SESSION_TMPDIR:-}" ]; then
    export TMPDIR="$DSH_SESSION_TMPDIR" TEMP="$DSH_SESSION_TMPDIR" TMP="$DSH_SESSION_TMPDIR"
  fi
  export PATH="$VIRTUAL_ENV/bin:$NPM_CONFIG_PREFIX/bin:$PATH"
  export XDG_CACHE_HOME=/tmp/workthink-cache
  export PIP_CACHE_DIR="$XDG_CACHE_HOME/pip" NPM_CONFIG_CACHE="$XDG_CACHE_HOME/npm"
fi
