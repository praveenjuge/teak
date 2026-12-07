# Errors and resilience

When a read or save fails or the connection drops, Teak says what happened where it happened and keeps what the person made: errors stay inside the app, an unsaved recording stays in its dialog, images retry with a fresh link, and failed deletes, sign-outs and going offline are reported.

## Sub-features

Each id's expected results are in its step.

- `errors-page` (**Page**; Settings shows it under its header), `errors-sidebar-folders` (**Folders**; nothing in the collapsed rail), `errors-tags-summary` (**Tags summary**: two failed attempts, each a failed request or 45 s without a summary, 5 s apart, so ~95 s for a hung one; a later summary replaces the error), `errors-recording-save` (**Recording**), `errors-media-refresh` (**Link image**, **Dialog image**: one fresh-link retry, then link tiles show their screenshot), `errors-bulk-delete-forever`, `errors-sign-out`, `errors-offline`, `errors-theme-toggle` (steps of those names).
- `errors-delete-account`: a deletion that went through is never reported failed (a failed sign-out after it lands on sign-in); reopening "Delete account" clears the last error.

## How to get to it (user POV)

- Any library page, `/tags`, Settings, the sidebar's Folders. "New" → "Record audio" (`R`). Link tiles and media dialogs. `/trash` → "Delete forever". Ctrl+K "Sign out", "Toggle theme". Offline. Settings → Account → "Delete account".

## Driving it with Playwright

`scripts/app-api-faults.cjs` fails or rewrites named functions on one page's `POST <apiOrigin>/app/...`; `page.route` fails images. Sign in first and save `storageState`.

- **Page.** `injectFaults(page, { failQuery: (n) => n === "listTagSummary" })`, `/tags`: "Something went wrong. Please try again." with "Try again" (reloads); "Everything" still visible.
- **Folders.** `failQuery: (n) => n === "listFolders"`: "Couldn't load your folders." with "Try again".
- **Tags summary.** `rewriteQuery: (n) => (n === "listTagSummary" ? null : undefined)`, `failRequest: (n) => n === "requestTagSummary"`, `/tags`, 9 s: no "Loading tags"; "Couldn't load your tags." with "Try again" (in place).
- **Recording.** Chromium with `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream`, mic allowed; `failRequest: (n) => n === "uploadAndCreateCard"`. `r`, 2 s, "Stop and Save": "Saving recording…" with "Download" (`recording_<time>.webm` or `.m4a`), then "Couldn't save the recording. Try again, or download it to keep it." with "Discard", "Download", "Try again"; nothing saved.
- **Link image.** "Tomato soup" preview (`link-preview-image%2F`) → 404, `failRequest: (n) => n.startsWith("POST /v1/cards/") && n.endsWith("/media-url")`; search `tomato`: screenshot shown, no page error.
- **Dialog image.** "Coral lily"'s first `/detail/` image → 403, `teak_retry` passes: `/?card=<id>` loads from `teak_retry`.
- **Bulk delete forever.** Two trashed marked notes; `failRequest: (n, args) => n === "DELETE /v1/cards/<first id>" && args.permanent === "true"`; `/trash?q=<marker>`, select both, "Delete forever": "1 card selected". Delete both via the API.
- **Sign out.** `page.route` `abort()`s POSTs with a `next-action` header; palette "Sign out": "Failed to sign out. Please try again.", still on `/`.
- **Offline.** `context.setOffline(true)`: "You're offline. Changes will save when you reconnect."; a note saved now: "You're offline. This note will save when you reconnect."; `setOffline(false)`: "Saved".
- **Theme toggle.** `colorScheme: "light"`, System: "Toggle theme" twice; `localStorage.theme` `dark`, then `system`.

## Gotchas

- Inject faults before the first navigation; the browser rereads what the server render read on mount, so faults still show.
- Playwright's WebKit allows clipboard writes after an await; `hooks/__tests__/useCardClipboard.test.ts` covers image copy.
- If the route misses, the sign-out check really signs out; sign in again.
- Don't delete the stack's dev account; `lib/__tests__/accountDeletion.test.ts` and `hooks/__tests__/useSettingsController.delete.test.tsx` cover deletion.
