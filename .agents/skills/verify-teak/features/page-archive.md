# Saved copies of pages

Every saved link gets a private copy of its page: one HTML file with text, styles, fonts and images inlined (up to 20 MB, text-only past that), made by the last card-processing step. The Chrome and Firefox extensions send the page as the browser shows it. The side panel's **Details** shows the copy's state; the API, SDK and CLI show `archive: { kind, bytes, capturedAt }`.

## Sub-features

- `archive-row`: the Details row's states.
- `archive-retry`: 408, 425, 429 and 5xx retry three times, 30 s apart.
- `archive-server`: copies from Teak's own fetch.
- `archive-extension`: the extension's page, sensitive fields cleared.
- `archive-refresh`: "Refresh details" makes a new copy.
- `archive-api`: `archive` on cards and snapshot uploads.
- `archive-object`: served under a sandbox CSP.

## How to get to it (user POV)

- A link card's **Details**; the extension (⌥⇧S); **More actions** → "Refresh details".

## Driving it with e2e MCP and the API

Preconditions: seed `page-archive-mix` ([README](./README.md), "Seeding a pack") for **States**; the full and text-only cards store no copy, so only their Details row is real. Without the link-fetch Container (x86-64 Docker or `TEAK_DEV_CONTAINERS=1`) a live save ends "Couldn't save a copy" / "The page couldn't be reached"; extension saves and snapshot uploads still archive.

- **States.** Under `#scenario-page-archives`: "A full copy, 40 KB…" → "Archived copy" and a size; "A page too large to keep whole" → "Text only"; "A copy still being saved" → "Saving a copy…"; "A page Teak can't open" → "Couldn't save a copy", info "Teak can't open this page"; "A page that no longer exists" → "The page no longer exists"; "A site that turns Teak away" → "The site turns away automated visitors. Save the page with the Teak browser extension to keep a copy."
- **End to end.** `bun run --cwd packages/tests e2e src/web/link-states.e2e.ts` runs **States**.
- **Live save.** `https://example.com`: Details goes "Saving a copy…" → "Archived copy"; `GET /v1/cards/<id>` and `bun apps/cli/src/index.ts cards get <id> --json` show `archive.kind: "full"`.
- **Snapshot.** gzip a page, `POST /v1/page-snapshots/upload` with `{ "bytes": <gzip size> }`, `PUT` it to `uploadUrl` (`Content-Type: application/gzip`), `POST /v1/cards` with `url` and `pageSnapshotKey`: `archive` appears. 20 MiB + 1 answers `413 PAGE_SNAPSHOT_TOO_LARGE`; another account's key saves without it.
- **Extension.** Signed in ([Browser extension](./extension.md)), fill a search box and a password field, ⌥⇧S. The stored copy (signed file URL; Local Explorer locally) has the search word, not the password.
- **Object.** The signed URL answers `Content-Security-Policy: sandbox; default-src 'none'; …` and `Cross-Origin-Resource-Policy: cross-origin`.
- **Refresh.** `archive.capturedAt` moves forward; the old object is deleted.

## Gotchas

- The copy comes after the summary, up to minutes later; a failed copy never fails the card.
- `<img>` at a private address or `file:` becomes a grey box (SSRF policy).
- JavaScript-only pages archive near-empty from the server; Safari's extension sends no page.
