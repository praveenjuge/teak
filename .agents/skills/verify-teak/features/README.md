# Teak verification map

Read this index, then follow the matching feature file. Launch, doctor, evidence, proof and cleanup are in [`../SKILL.md`](../SKILL.md).

## Baseline preconditions

- The stack is running and the doctor exits 0; never drive the E2E suite's stack while `bun run --cwd packages/tests e2e` runs.
- The account is the one in `.agents/.state/stack.json`. Its vault holds the onboarding cards (`packages/shared/onboarding/cards.ts`) and the `sample` pack (`apps/core-worker/src/backend/devSeed/sample.ts`), with the folder "Start here", the smart folder "Moodboard" and favorites. Never assume the grid is empty or a new card comes first.
- The run has a marker, `verify-<run-id>`, and an evidence folder, `.agents/.state/verify/<run-id>/`.

## Driving conventions

- Single-key shortcuts fire only with focus outside a text field: press `Escape` first.
- Hover-only card buttons ("Favorite", "More actions", "Select", "Open link") need a `hover`, or `right_click` for the same menu.
- Markers must not be color, style, time or command words ("orange", "minimal", "today", "fav").
- API, CLI and MCP steps run from the repo root with the `scripts/api-key.ts` key ([API, CLI and MCP](./api-cli-mcp.md)).
- Seeding a pack: the backend seeds an account that has signed in once: `curl -sS -X POST "$(jq -r .urls.apiOrigin .agents/.state/stack.json)/internal/dev/seed" -H 'Authorization: Bearer teak-local-admin-token-0001' -H 'content-type: application/json' -d '{"workosUserId":"<id>","pack":"<pack>"}'`. The dev account's `<id>` is `jq -r .userId .agents/.state/local-dev-account.json`; an E2E account's is its emulator user's `id`. The backend has four packs: `sample`, `ordering` (add `"page"` 0–4), `reader-mix` and `dead-links` (add `"origin"`). No seed makes the other packs recipes name: make the cards by hand or report the step unreachable.
- Undo every change you make to a seeded card.

## Feature entry contract

Each file is one area: an H1, one paragraph, then exactly four H2s in order: `Sub-features`, `How to get to it (user POV)`, `Driving it with <harness>`, `Gotchas`. Inside each H2, an H3 per feature (the docs file has one feature and none). A step an end-to-end spec already proves isn't written out: the feature's **Proved by** line names the spec and the steps it covers, so run the spec instead. Write out only what no spec drives. `scripts/repo/verify-feature-map.test.ts` checks the shape and that the list below names every file by its H1.

## Features

- [Account, settings and the app shell](./account.md) covers sign-in and sign-out, Settings, language, the installed web app, and errors and resilience.
- [Capture and notes](./capture.md) covers the composer, uploads and recording, palette colors, tables in notes and `[[` card links.
- [Library](./library.md) covers search and its operators, views, tags, folders and folder rules, pinned cards, card tiles and card actions.
- [Links and reading](./links.md) covers `/open/<cardId>`, saved copies of pages, the reader, highlights, and transcripts and video facts.
- [Import and export](./import-export.md) covers every import source, the failed-rows report, exports and the weekly limit.
- [API, CLI and MCP](./api-cli-mcp.md) covers the REST API, CLI, MCP server, Teak in Claude and the app API.
- [Backend and background work](./backend.md) covers health, sessions, card processing, crons, backups, Save by email and self-hosting.
- [Docs site](./docs.md) covers the docs site and its `.md` mirrors.
- [Apple and Android apps](./native-apps.md) covers the iPhone, iPad, Mac and Android apps on the E2E stack.
- [Browser extension and Raycast](./extensions.md) covers the browser extension in Chromium and the Raycast commands, card actions and AI tools.

## Not mapped yet

The extension's popup, context menu and inline buttons (their language follows the account, see [Language](./account.md#language)), and billing ("Upgrade to Pro" with Polar's sandbox). The Apple and Android apps need a Mac with Xcode or the Android SDK; cloud sessions have neither.
