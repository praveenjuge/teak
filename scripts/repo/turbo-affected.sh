#!/bin/sh
# Runs turbo with `--affected` measured from where this branch left
# origin/main. Turbo's default base is local `main`, which in a worktree is
# often far behind, so every task looked affected. Offline, the last fetched
# origin/main still works; without it, local main; without either, Turbo's
# default. An exported TURBO_SCM_BASE wins.
if [ -z "${TURBO_SCM_BASE:-}" ]; then
  base="$(git merge-base HEAD origin/main 2>/dev/null || git merge-base HEAD main 2>/dev/null)"
  if [ -n "$base" ]; then
    export TURBO_SCM_BASE="$base"
  fi
fi
PATH="$(git rev-parse --show-toplevel)/node_modules/.bin:$PATH" exec turbo "$@"
