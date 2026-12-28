# Analytics and the self-driving run

Last reviewed: 2026-12-23

Analytics, errors, web replays, feedback and AI cost all go to one PostHog project.

## Project

- PostHog project **Teak** (id `660923`), US Cloud: <https://us.posthog.com/project/660923>
- Public project token: `phc_nMZjok7SyRwAJVbk34ifkYukb3vzhLBx89WQLju89yBn`, used only by production builds. `scripts/repo/teak-posthog-token.test.ts` keeps it out of every file but the production `wrangler.jsonc`, its types and this guide.
- People are identified by `teakUserId` (`teak_…` or older `k97…`), never the WorkOS `external_id`; ownerless events go to `teak-anonymous`.
- Person property `is_internal` (boolean; filter on `true`, not the string) is set at signup for `e2e-…` accounts and the Core Worker's `POSTHOG_INTERNAL_ACCOUNTS` (unset today), with no backfill. Insights exclude the "Internal / Test users" cohort and `e2e-` emails by default.

## Surfaces

Split any insight by `$lib`.

| Surface | `$lib` | Sends | Code |
| --- | --- | --- | --- |
| Web app | `web` | Pageviews, vitals, exceptions, client events, replay, survey | `apps/web/src/lib/posthog-client.ts`, `posthog-config.ts` |
| Web server | `teak-web-server` | Requests the Worker failed to answer | `apps/web/src/server.ts` |
| Core Worker backend | `teak-backend` | Server events (no exceptions) | `apps/core-worker/src/backend/writes/outbox.ts` |
| Core Worker | `teak-files-worker` | Errors, non-retryable workflow failures, `$ai_generation` | `apps/core-worker/src/telemetry.ts`, `src/workflows/telemetry.ts` |
| Browser extension | `teak-extension` | Errors, extension events | `apps/extension/lib/telemetry.ts` |
| Apple app | `posthog-ios` | Lifecycle, crashes, a few client events, survey (iPhone, iPad); extensions send nothing | `apps/apple/Teak/App/PostHogReporting.swift` |
| Android app | `posthog-android` | As Apple, through `core/data/.../Analytics.kt` | `apps/android/.../TeakApplication.kt` |

Clients send the release as `$app_version` (web adds `commit_sha`); the backend's events carry neither. Web source maps upload as `teak-web` `<version>+<commit>` (`apps/web/scripts/posthog-sourcemaps.ts`) and are then deleted. Server-side batches send `$geoip_disable: true`, except the extension's.

## Traces

Effect spans go to PostHog tracing (beta, OTLP `https://us.i.posthog.com/i/v1/traces`, `Authorization: Bearer <project token>`). Apps load `traceExport` from `@teak/api/tracing` and post to the Core Worker's `POST /api/otlp/v1/traces` (`apps/core-worker/src/backend/tracing/otlpProxy.ts`), which adds the token, so no client holds it. Their `/v1` calls carry a `traceparent`; a sampled one makes the Core Worker export that request's spans in the same trace (`src/services/clientTraces.ts`), and the vault Durable Object's too (`serveRead`/`serveWrite` take the `traceparent`), other requests stay on Workers custom spans only. Spans keep only allow-listed attributes (`isExportableAttribute`): never URLs, queries, search text or card content. Resource `service.name` tells surfaces apart (`teak-backend` for the Worker).

## Event catalog

`packages/shared/analytics.ts` holds every event and its typed properties; add events there first. Rules:

- Keep properties low-cardinality. Never send card content, URLs, file names, search text, prompts or outputs; send qualifier keys, short reason codes and size buckets instead.
- Search (`?q=`) and shared text (`?title=`, `?text=`, `?url=`) are masked by `MASKED_URL_PARAMS` in `posthog-config.ts`. Keep such text out of other URL parameters, or add the parameter there.
- Backend events carry `surface: backend`, so their own property is `source`, not `surface`.

Client events (`captureEvent`): `card_opened`, `card_limit_reached`, `upgrade_prompt_shown`, `upgrade_clicked`, `card_create_submitted`, `search_performed`, `search_operator_used`, `similar_search_opened`, `revisit_started`, `revisit_finished`, `card_thumbnail_replaced`, `card_thumbnail_reset`, `card_backlink_opened`, `card_done_toggled`, `card_pin_toggled`, `card_pins_reordered`, `link_pdf_saved`, `file_upload_completed`, `file_upload_failed`, `import_started`, `import_completed`, `import_failed`, `export_started`, `export_completed`, `export_failed`, `checkout_started`, `checkout_opened`, `signed_in`, `extension_card_saved`, `extension_omnibox_used`, `extension_save_failed`, `locale_changed`, `dead_link_checked`, `archived_copy_opened`, `reader_opened`, `grid_first_page_shown`.

Server events (`queueBackendEvent`): `user_signed_up`, `auth_failed`, `card_limit_reached`, `card_archived`, `card_deleted`, `card_created`, `card_create_failed`, `card_resaved`, `link_paste_saved`, `card_processing_completed`, `card_processing_failed`, `page_archived`, `page_archive_failed`, `article_extracted`, `highlight_created`, `highlight_note_saved`, `highlight_removed`, `checkout_completed` (sets `plan: pro`), `subscription_ended` (sets `plan: free`), `checkout_failed`, `billing_portal_opened`, `email_save_toggled`, `email_received`, `email_attachment_saved`, `email_attachment_skipped`, and the client card events above with `source: api` (public API, MCP, SDK, CLI).

Not obvious from the names:

- Funnel: `card_limit_reached` → `upgrade_clicked` → `checkout_started` → `checkout_completed`.
- A refusal inside the apps' own save rolls back what it queued, so the apps send `card_limit_reached` as a client event; `card_create_failed` likewise only arrives from code that catches the error.
- `search_performed` counts at most the first page; the apps send it without `qualifiers`.
- Android keeps a closed Revisit deck, so reopening sends `revisit_started` again.
- `auth_failed` comes from an hourly sweep of WorkOS's Events API (`apps/core-worker/src/backend/background/sweeps.ts`), sent to `teak-anonymous` with addresses scrubbed.
- `page_archive_failed`: 408, 425, 429 and 5xx count only after three retries. Archive and article events never fail the card.
- Mail refused at delivery and failed attachment uploads have no event (the Worker logs `upload_refused`).
- `$ai_generation` (Core Worker) uses PostHog's `$ai_*` properties; cost comes from `apps/core-worker/src/ai/aiPricing.ts`. Never prompts or outputs.
- `api_request` (each `/v1` or `/mcp` request) and `mcp_tool_called` (each tool call in one) cover every caller, sampled at 20% and named to no one (`apps/core-worker/src/requestTiming.ts`): count each as `1 / sample_rate`. Requests that started a new isolate are always sent, marked `cold_start` (the Worker) or `vault_start = isolate` (the vault); `vault_start = object` is a sleeping vault waking. `duration_ms` can't include the Worker's own start, because its clock stands still while it loads; the answer's `Server-Timing: worker;desc=start` lets a probe from outside time that.

`$exception` events are built and scrubbed in `packages/shared/posthog.ts`. PostHog stores one whose frames name an unknown `platform` but never files it as an issue; its `$cymbal_errors` property then says why. Retryable backend errors aren't reported.

## Performance rules

- posthog-js never joins the initial bundle; `src/lib/client-telemetry.ts` loads it when idle.
- Real-user speed: PostHog's `$web_vitals` (LCP, INP, CLS, FCP) plus `grid_first_page_shown` (`src/lib/gridTiming.ts`): ms from navigation start to the first painted grid page, once per load that opened on the grid, with `server_ms` (first byte, the 103 Early Hints when sent), `html_ms` (HTML arrived), the page's `Server-Timing` parts as `server_auth_ms`, `server_session_ms`, `server_data_ms`, `server_loaders_ms`, `server_render_ms`, `server_app_ms` and Cloudflare's `server_cfworker_ms` (`src/server/serverTiming.ts`; a Worker's clock stops during CPU work, so CPU-heavy parts read low and `cfworker` holds the wall time), `navigation`, `view`, `card_count`, and `hidden` (exclude `hidden = true` from timing insights). Split by `$geoip_country_code` and `$device_type`. The same timing also goes out as the OTLP histogram `teak.web.grid_first_page` (ms; labels `view`, `navigation`, `device`; service `teak-web`) through `POST /api/otlp/v1/metrics` to PostHog metrics (open alpha), only where traces export and never for hidden loads (`src/lib/gridMetrics.ts`). CI's size budget is in `scripts/ci/size-budget.json`.
- Everything loads through the same-origin `/ingest` proxy (`src/server/analyticsProxy.ts`), so CSP needs no third-party hosts.
- Keep the feedback tab on the right; `lowerFeedbackTab` only works there.
- No click autocapture, heatmaps, dead clicks, console logs or network capture. No feature flags, but `/flags` loads for survey targeting.
- Server-side capture sends one `/batch/` per unit of work (`createPostHogBatch`). The backend's events reach PostHog through the vault outbox (`apps/core-worker/src/backend/background/dispatch.ts`), best effort.
- Native SDKs flush in the background (`flushAt` 20, every 30 s); screen views, replay and flag preloading off.

## Env vars

| Name | Where | Notes |
| --- | --- | --- |
| `VITE_PUBLIC_POSTHOG_PROJECT_TOKEN` | `teak-frontend` production build | Inlined only with `TEAK_ANALYTICS_ENABLED=true` (`apps/web/src/lib/analyticsGate.ts`) |
| `TEAK_ANALYTICS_ENABLED` | `teak-frontend` production build; opted-in self-hosted web builds | Unset, a web build sends nothing |
| `POSTHOG_PROJECT_TOKEN` | GitHub secret, Core Worker var | Also feeds Apple and extension release builds |
| `WXT_POSTHOG_PROJECT_TOKEN` | Extension Release workflow | From `POSTHOG_PROJECT_TOKEN` |
| `POSTHOG_ANDROID_TOKEN` | Local Android release env or Gradle property | Release builds only |
| `POSTHOG_CLI_API_KEY`, `POSTHOG_CLI_PROJECT_ID` | `teak-frontend` build, GitHub secrets, local Android env | Symbol uploads; skipped when unset |
| `POSTHOG_CLI_HOST` | Workflows | `https://us.posthog.com` |
| `POSTHOG_PROJECT_ID` | Self-hosted only | Unset is `660923` |
| `POSTHOG_INTERNAL_ACCOUNTS` | Core Worker (optional, unset) | Addresses and `@domain`s for `is_internal` |
| `POSTHOG_PERSON_DELETION_API_KEY` | Core Worker secret | `person:write` key for account deletion (`apps/core-worker/src/backend/background/purges.ts`); required wherever the token is set |

## Dashboards, alerts and survey

Events have descriptions in PostHog's data management. Links: `https://us.posthog.com/project/660923/dashboard/<id>` and `.../surveys/<id>`.

| Item | ID |
| --- | --- |
| Dashboards: Growth & activation (home), Cards & AI pipeline, Revenue, Reliability, Web traffic, Speed (web vitals + first grid page, p75, test accounts excluded) | 2201877, 2201878, 2201879, 2201880, 2201829, 2533092 |
| Alerts (hourly, email): New error issue (insight `QjW9RAVi`), Checkout failed (insight `xkZQ2tkH`) | `01a13143-d6ce-0000-799f-c53dc3d8b386`, `01a13143-dcde-0000-369c-7a2ab5474e66` |
| Survey: Send feedback (web tab) | `01a13144-47ae-0000-cc6e-2e48a7b78868` |
| Survey: How is Teak working for you? (after a first `revisit_finished`) | `01a1f43d-5a7c-0000-84bb-043b1177b41b` |
| Action: Card created | 383445 |
| Cohorts: Internal / Test users (`is_internal`, `$internal_or_test_user`, `@praveenjuge.com`, two test accounts); Pro users; E2E accounts; Activated (5+ cards in 7 days) | 632389, 632412, 632413, 632414 |

The new-issue alert is an insight alert on a SQL count of new issues, since no error-tracking integration is connected. Use `alert-get`, not `system.alerts`, for check history.

Project settings: timezone Asia/Kolkata; web vitals, exception autocapture and surveys on; replay records every session until weekly web users pass about 200 (minimum 2 s, text and inputs masked, media blocked, `https://teakvault.com` only, the web app at /app).

## Self-driving run

Daily scheduled run: read PostHog (project 660923), fix what is broken or slow, check yesterday's fixes, and keep the agent guides true.

The run's log is the PostHog notebook "Teak self-driving log": read the last few entries, then append today's. Change this file only for a lesson that will matter again.

### Every run

- Start the local stack with `bun run dev --detach` (about 75 s; needs no keys), check it with `bun .agents/skills/verify-teak/scripts/doctor.ts`, and prove web, API, MCP and CLI changes on it. If this run started it, stop it at the end with `bun run dev --stop`. Never leave plain `bun run dev` in the background. If a run refuses the command, use the extension proof below, unit tests and CI, and say so in the PR.
- Order: inbox (`inbox-reports-list`) → error tracking (`query-error-tracking-issues-list`, `-24h`, by users, then by `first_seen`) → product events → web vitals → surveys → Cloudflare.
- Check the latest `Unit Tests` and `E2E` runs on `main`, and the Workers Builds deploys of the Core Worker.
- A fail event (`card_create_failed`, `export_failed`, …) is "not found in taxonomy" until it first fires: that means zero, not a typo.
- Before counting "users" on an error, check `$lib` and `distinct_id`: one crash-looping device inflates it.
- Never auto-merge changes touching schema, auth/WorkOS, billing/Polar, secrets/env, user-data deletion, release/version files or major dependency bumps.

### Mondays: keep the guides true

After the health check, audit the agent guides and open one PR that fixes what drifted. Merge it yourself only when it changes guides and nothing else.

1. Run `bun --no-env-file test scripts/repo/agent-guide-paths.test.ts`; a failure names a guide pointing at a missing file.
2. Pick at most three guides whose `Last reviewed:` is over 60 days old (`grep -r "^Last reviewed:" .agents`), oldest first.
3. Check every command, file, env var and number against `main`. Delete what's no longer true or repeats a docs page or code comment; fix the rest; move what a self-hoster or contributor needs into the docs. Set `Last reviewed:` to today.
4. Every fourth Monday, audit the feature map ("Keeping the map honest" in `.agents/skills/verify-teak/SKILL.md`) and fix the recipes that drifted.

### Useful queries

- Product health: `SELECT event, properties.card_type, properties.source, count() FROM events WHERE timestamp > now() - interval 24 hour AND event IN ('card_created','card_create_failed','card_processing_failed','card_processing_completed') GROUP BY 1,2,3`
- Stack frames: `JSONExtractArrayRaw(toString(properties.$exception_list))`.
- HogQL reserves `first`, `last` and `fn`: alias them (`firstseen`, `lastseen`).

### Tool tips

- GitHub `actions_list` output is huge: parse the saved file with Python (`json.loads(t[t.index('{'):])`), or use `actions_get list_workflow_jobs`, then `get_job_logs` with `tail_lines` ≈140 for failing test names.
- After `bun install --frozen-lockfile` (~20 s), `bun test` works in `apps/core-worker` except three rendering tests that need a real Chrome.
- Without the stack, the extension still runs for proof: `(cd apps/extension && VITE_PUBLIC_API_URL=http://localhost:4102/api bunx wxt build --mode development)`, load `apps/extension/.output/chrome-mv3-dev` in Playwright under Xvfb, route `localhost:4102` (`/api/v1/me` answers `{ data: { id, locale, … } }`), seed the sign-in as in verify-teak `ext-errors`, and write the `chrome.storage.local` state the background would. For a real right-click, `apt-get install -y xdotool`, and serve the test page from a local server, say on port 8099, that answers as `http://cdn.example.com` with the Playwright `args` entry `"--host-resolver-rules=MAP cdn.example.com:80 127.0.0.1:8099"` (add `"--no-proxy-server"` in a cloud session).
- A failing test on `main` that the merge didn't touch: run it in parallel (14 processes on 4 cores) to reproduce it under load before calling it a race.
