# Self-driving playbook

Last reviewed: 2026-12-09

Daily scheduled run: read PostHog (project 660923), fix what is broken or slow, check yesterday's fixes, and keep the agent guides true. Events: `.agents/guides/analytics.md`.

The run's log is the PostHog notebook "Teak self-driving log": read the last few entries, then append today's. Change this file only for a lesson that will matter again.

## Every run

- Don't run `bun run dev` in the routine; rely on unit tests, typecheck and CI.
- Order: inbox (`inbox-reports-list`) → error tracking (`query-error-tracking-issues-list`, `-24h`, by users, then by `first_seen`) → product events → web vitals → surveys → Cloudflare.
- Check the latest `Unit Tests` and `E2E` runs on `main`, and the Workers Builds deploys of the Core Worker.
- A fail event (`card_create_failed`, `export_failed`, …) is "not found in taxonomy" until it first fires: that means zero, not a typo.
- Before counting "users" on an error, check `$lib` and `distinct_id`: one crash-looping device inflates it.
- Never auto-merge changes touching schema, auth/WorkOS, billing/Polar, secrets/env, user-data deletion, release/version files or major dependency bumps.

## Mondays: keep the guides true

After the health check, audit the agent guides and open one PR that fixes what drifted. Merge it yourself only when it changes guides and nothing else.

1. Run `bun --no-env-file test scripts/repo/agent-guide-paths.test.ts`; a failure names a guide pointing at a missing file.
2. Pick at most three guides whose `Last reviewed:` is over 60 days old (`grep -r "^Last reviewed:" .agents`), oldest first.
3. Check every command, file, env var and number against `main`. Delete what's no longer true or repeats a docs page or code comment; fix the rest; move what a self-hoster or contributor needs into the docs (`.agents/README.md`). Set `Last reviewed:` to today.
4. Every fourth Monday, audit the feature map ("Keeping the map honest" in `.agents/skills/verify-teak/SKILL.md`) and fix the recipes that drifted.

## Useful queries

- Product health: `SELECT event, properties.card_type, properties.source, count() FROM events WHERE timestamp > now() - interval 24 hour AND event IN ('card_created','card_create_failed','card_processing_failed','card_processing_completed') GROUP BY 1,2,3`
- Stack frames: `JSONExtractArrayRaw(toString(properties.$exception_list))`.
- HogQL reserves `first`, `last` and `fn`: alias them (`firstseen`, `lastseen`).

## Tool tips

- GitHub `actions_list` output is huge: parse the saved file with Python (`json.loads(t[t.index('{'):])`), or use `actions_get list_workflow_jobs`, then `get_job_logs` with `tail_lines` ≈140 for failing test names.
- After `bun install --frozen-lockfile` (~20 s), `bun test` works in `apps/core-worker` except three rendering tests that need a real Chrome.
- `bun run dev --local` no longer exists (Convex is gone); the local stack is `bun run dev --detach`, which the auto-mode classifier has refused in scheduled runs. Without it, the extension popup still renders for proof: `VITE_PUBLIC_API_URL=http://localhost:4102/api bunx wxt build --mode development`, load `.output/chrome-mv3-dev` in Playwright under Xvfb, route `localhost:4102` (`/api/v1/me` answers `{ data: { id, locale, … } }`), seed the sign-in as in verify-teak `ext-errors`, and write the `chrome.storage.local` state the background would.
