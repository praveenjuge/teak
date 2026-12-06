# Teak verification map

Read this index, then follow the matching feature file. Launch, doctor, evidence, proof and cleanup are in [`../SKILL.md`](../SKILL.md).

## Baseline preconditions

- The stack is running and the doctor exits 0; never drive the E2E suite's stack while `bun run --cwd packages/tests e2e` runs.
- The account is the one in `.agents/.state/stack.json`. Its vault holds the onboarding cards (`packages/convex/shared/onboarding/cards.ts`) and the `sample` pack (`apps/api-worker/src/devSeed/sample.ts`), with the folder "Start here", the smart folder "Moodboard" and favorites. Never assume the grid is empty or a new card comes first.
- The run has a marker, `verify-<run-id>`, and an evidence folder, `.agents/.state/verify/<run-id>/`.

## Driving conventions

- Single-key shortcuts fire only with focus outside a text field: press `Escape` first.
- Hover-only card buttons ("Favorite", "More actions", "Select", "Open link") need a `hover`, or `right_click` for the same menu.
- Markers must not be color, style, time or command words ("orange", "minimal", "today", "fav").
- API, CLI and MCP steps run from the repo root with the `scripts/api-key.ts` key ([api-cli-mcp](./api-cli-mcp.md)).
- Seeding a pack: teak-api seeds an account that has signed in once: `curl -sS -X POST "$(jq -r .urls.apiOrigin .agents/.state/stack.json)/internal/dev/seed" -H 'Authorization: Bearer teak-api-local-admin-token-0001' -H 'content-type: application/json' -d '{"workosUserId":"<id>","pack":"<pack>"}'`. The dev account's `<id>` is `jq -r .userId .agents/.state/local-dev-account.json`; an E2E account's is its emulator user's `id`. teak-api has four packs: `sample`, `ordering` (add `"page"` 0–4), `reader-mix` and `dead-links` (add `"origin"`). Other packs exist only in Convex's seed (`packages/convex/devSeed.ts`), which no local stack runs: make the cards by hand or report the step unreachable.
- Undo every change you make to a seeded card.

## Feature entry contract

An H1, one paragraph, then exactly four H2s in order: `Sub-features`, `How to get to it (user POV)`, `Driving it with <harness>`, `Gotchas`. `scripts/repo/verify-feature-map.test.ts` checks it and that the list below names every file by its H1.

## Features

- [Sign in and sign out](./sign-in.md) covers sign-in, sign-out and first paint.
- [Capture](./capture.md) covers the composer, Focus, the "New" menu, uploads and recording.
- [Find](./find.md) covers search, qualifiers, views, tags, folders and the palette.
- [Card actions](./card-actions.md) covers the card dialog, favorites, archive, Trash and bulk actions.
- [Card tiles in the grid](./card-tiles.md) covers how each card type looks and behaves in the grid.
- [Palette colors](./palette-colors.md) covers editing a palette's colors.
- [Settings](./settings.md) covers the Settings pages, devices, API keys and plan.
- [API, CLI and MCP](./api-cli-mcp.md) covers the REST API, CLI and MCP server.
- [App API](./app-api.md) covers `POST /app/<module>/<name>` with an AuthKit session.
- [Teak in Claude](./claude-connector.md) covers the card view, the Claude plugin and the reviewer seed.
- [Link transcripts and video facts](./link-transcripts.md) covers Vimeo and podcast transcripts and YouTube facts.
- [Card links](./card-links.md) covers `[[` links and backlinks.
- [Pinned cards](./pinning.md) covers the "Pinned" row and `is:pinned`.
- [Search operators](./search-operators.md) covers `-`, `OR` and parentheses in search.
- [Tables in notes](./note-tables.md) covers tables in notes and native checklists.
- [teak-api](./teak-api.md) covers the backend Worker: health, sessions, background work, crons and backups.
- [Card processing](./card-processing.md) covers background work after a save, via Local Explorer.
- [Self-hosting](./self-hosting.md) covers `bun run deploy:self-host`, telemetry and `BILLING_DISABLED`.
- [Save by email](./save-by-email.md) covers mail becoming cards.
- [Language](./language.md) covers switching language and the `en-XA` pseudo-locale.
- [Opening links](./open-links.md) covers `/open/<cardId>` and archived copies.
- [Import](./import.md) covers every import source and the failed-rows report.
- [Export](./export.md) covers exports and the weekly limit.
- [Saved copies of pages](./page-archive.md) covers a link's saved copy.
- [Reader view](./reader.md) covers the Preview · Read toggle and articles.
- [Highlights](./highlights.md) covers highlights in Read and the API.
- [Errors and resilience](./errors.md) covers failed reads, saves, media and sign-outs.
- [Folder rules](./folder-rules.md) covers a folder's tag and auto-file rules.
- [Docs site](./docs.md) covers the docs site and its `.md` mirrors.
- [Apple app (iPhone, iPad, Mac)](./apple.md) covers the iPhone, iPad and Mac app on the E2E stack.
- [Android app](./android.md) covers the Android app on emulators against the E2E stack.
- [Browser extension](./extension.md) covers the browser extension in Chromium.
- [Installed web app](./web-install.md) covers installing and the share target.
- [Raycast](./raycast.md) covers the commands, card actions and AI tools.

## Not mapped yet

The extension's popup, context menu and inline buttons (their language follows the account, see [Language](./language.md)), and billing ("Upgrade to Pro" with Polar's sandbox). The Apple and Android apps need a Mac with Xcode or the Android SDK; cloud sessions have neither.
