# Loaded by the native non-interactive Bash tool after sandbox setup.
if [ "${DSH_SHELL:-}" = 1 ]; then
  unset BASH_ENV
  export PATH="$VIRTUAL_ENV/bin:$NPM_CONFIG_PREFIX/bin:$PATH"
  export XDG_CACHE_HOME=/tmp/workthink-cache
  export PIP_CACHE_DIR="$XDG_CACHE_HOME/pip" NPM_CONFIG_CACHE="$XDG_CACHE_HOME/npm"
fi
