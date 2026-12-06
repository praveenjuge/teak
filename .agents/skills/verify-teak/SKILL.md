---
name: verify-teak
description: Drive the real Teak web app, REST API, CLI and MCP server the way a user does, and capture proof that a change works. Use before calling any Teak change done, to reproduce a bug, or when asked to verify, prove, demo or screenshot Teak behavior. Covers launching the dev stack, a read-only health check, feature-by-feature recipes in features/, evidence, and cleanup.
---

# Verify Teak

Prove a change in the running app: launch, doctor, drive the touched features through their user entry points, keep evidence, clean up. Recipes are in [`features/`](features/README.md); read its README first. Take every URL and port from `bun run dev --status` (`--json`: `stack.urls`, `ports`), never from a recipe: each worktree has its own.

## Launch

```bash
bun run dev --detach
```

It starts teak-api and the Core Worker in workerd, the WorkOS emulator and the web app ("The local stack" in `apps/docs/content/docs/(open-source)/development.mdx`). The first signed-in load can show "Loading cards" for up to a minute.

- The account is in `.agents/.state/stack.json` (`account.email`, `account.password`; kept in `.agents/.state/local-dev-account.json`), seeded once with about 30 sample cards.
- Both Workers reload on save. Functions in `packages/convex` don't run locally; only the shared code teak-api imports does.
- Don't background plain `bun run dev`: the agent tool stops it after 30 minutes. `--local`, `--push` and `--teak-api` are gone.
- Without `bunx wrangler login`, Workers AI, Browser Rendering and Vectorize are fakes (no search by meaning). Containers (link fetching, screenshots) run only on x86-64 Docker or with `TEAK_DEV_CONTAINERS=1`; on Apple silicon a saved link gets no title or picture. `--status` says which are real.
- Data persists. To start over: `bun run dev --stop`, then trash `.agents/.state/teak-api/dev`, `.agents/.state/core-worker/dev` and `.agents/.state/local-dev-account.json`.

## Doctor

Run before the first drive and after anything surprising:

```bash
bun .agents/skills/verify-teak/scripts/doctor.ts
```

Read-only: the stack is alive, anonymous `/` redirects to sign-in, teak-api answers `/v1/healthz`, the Core Worker `/__health`. Exit 1 means don't drive. If it passes but the UI is stuck ("We couldn't check your session"), reload or sign in again.

## Drive

**Web:** the `e2e` MCP server; `open_session` with `config: "packages/tests/e2e.config.ts"`. In a cloud session it attaches to a Chromium with a DevTools port, so a script can drive file choosers ("Cloud sessions in detail" in `development.mdx`).

- `observe` lists nodes by role and accessible name (ids last until the next observation); act with `tap`, `type`, `press`, `right_click`, `hover`, `select`, `upload`, `navigate`. Never use coordinates unless a file says the control has no node.
- `locate` prints a spec line for a test in `packages/tests`. Sessions start signed out ([sign-in](features/sign-in.md)).

**API, CLI and MCP:** the helper keeps the key in `.agents/.state/verify/api-key.json` and prints only a masked prefix:

```bash
bun .agents/skills/verify-teak/scripts/api-key.ts mint     # then: export TEAK_API_KEY="$(jq -r .key .agents/.state/verify/api-key.json)"
bun .agents/skills/verify-teak/scripts/api-key.ts check    # 200 while the key works, 401 once revoked
bun .agents/skills/verify-teak/scripts/api-key.ts revoke   # in cleanup
bun .agents/skills/verify-teak/scripts/api-key.ts session  # a 15-minute AuthKit session token, for the app API
```

teak-api serves `/v1/...` and `/mcp` at `urls.apiOrigin`; run the CLI from this checkout ([api-cli-mcp](features/api-cli-mcp.md)). Never copy a key off the screen.

**Data:** mark everything a run creates with `verify-<run-id>` (e.g. `verify-20261018-0427`) so cleanup finds exactly this run's data. Change seeded cards only through a recipe that restores them.

## Evidence

Every run writes to `.agents/.state/verify/<run-id>/` (git-ignored, kept by `--stop`):

- `notes.md`: doctor output, then one line per step: feature id, entry point, action, handle, observation.
- Screenshots: copy the file a `screenshot` result names (`[Image: source: …png]`) in as `<feature-id>-<step>.png`; video from `start_recording`/`stop_recording`.
- API, CLI and MCP: command, output and exit code via `tee`, secrets as `<redacted>`.

What counts as proof:

- The real user path (button, shortcut, command, endpoint), never an internal setter, test-only endpoint or database write.
- The action and the resulting state, read back from a second view: reload, another route, the API, or Local Explorer for background work.
- A bug fix shows the bug first on the same path, then gone.
- An unreachable step is reported with the route tried and the missing precondition, never as verified another way.

PR media show only the seeded account and seeded or marked cards ("Pull requests" in `development.mdx`).

## Cleanup

1. Permanently delete the run's cards (Trash, then "Delete forever" ([card-actions](features/card-actions.md)), or `DELETE /v1/cards/<id>` then `?permanent=true`). Revoke every key: `bun .agents/skills/verify-teak/scripts/api-key.ts revoke`, plus any made in Settings ([settings](features/settings.md)).
2. Undo seeded-card changes; `close_session` every `e2e` session.
3. Stop the stack only if this run started it (`bun run dev --stop`); never kill processes by name.

## Reporting back

When another agent asked you to verify, you verify; you don't change product code. Meet "What counts as proof" above, then return the run id, the doctor output, one line per step (feature id, entry point, action, what you observed), the evidence paths, and every step you could not reach with its missing precondition.

## Keeping the map honest

A user-facing feature change updates its feature file in the same PR and drives the new recipe once. If the app changed on purpose, fix the recipe; if the app is wrong, report the bug. Run `.agents/skills/maintain-verification-skill` to audit the map when recipes drift or before a release.
