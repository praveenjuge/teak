#!/bin/sh
# The commit hook's Turbo checks, measured from where this branch left
# origin/main (turbo-affected.sh). Every change to packages/shared, the files
# protocol or the SDK marks the docs typecheck affected, and it regenerates the
# OpenAPI and skills pages and runs blume check and validate (about 20 s), so
# the hook runs it only when apps/docs itself changed. CI runs it on every push.
set -e
affected="sh scripts/repo/turbo-affected.sh"
$affected run typecheck lint --affected --filter='!@teak/docs'
$affected run test test:repo --affected --filter=@teak/scripts --filter=@teak/mcp-app

base="${TURBO_SCM_BASE:-$(git merge-base HEAD origin/main 2>/dev/null || git merge-base HEAD main 2>/dev/null || echo HEAD)}"
if [ -n "$(git diff --name-only "$base" -- apps/docs)$(git ls-files --others --exclude-standard -- apps/docs)" ]; then
  $affected run typecheck --filter=@teak/docs
fi
