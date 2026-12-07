# Raycast

The Teak Raycast extension saves and finds cards from the keyboard: commands that list cards, card actions, Quick Save, Save to Teak, and AI tools (Search Teak Cards, List Teak Folders, Update Teak Card and the rest) on the same vault through the public API.

## Sub-features

- `ray-search`: qualifiers and Filters actions.
- `ray-card-actions`: archive and the other ⌘K actions.
- `ray-folders`: manual and smart folders as card lists.
- `ray-random`: 20 shuffled cards with Keep and Archive.
- `ray-similar`: similar cards.
- `ray-detail`: `[[` links, Linked from, link facts.
- `ray-tags`: rename, merge, delete tags.
- `ray-save`: Quick Save and Save to Teak with tags and a note.
- `ray-resave`: a re-save is one `POST /v1/cards` that moves the link to the top.
- `ray-trash-undo`: trashed stays gone until the toast's Undo.
- `ray-hidden`: help for hidden-card lists.
- `ray-ui`: layout, empty and failed lists, sign-in prompts.
- `ray-ai`: `search-cards`, `list-folders`, `update-card`.

## How to get to it (user POV)

- Raycast root search (Search Cards, Browse Tags, Quick Save…); ⌘K actions, ⌘P type menu; Raycast AI `@teak`.

## Driving it with Raycast and a Bun script

Preconditions:

- The E2E stack is running (never start or stop it); an emulator account with a key (`createSession` in `apps/apple/scripts/e2e-session.ts`, then `apiKeys.createUserApiKey`), seeded with `sample` ([README](./README.md), "Seeding a pack"). No seed makes `archive-mix`, `smart-folders`, `done-states` or `card-links`: make cards by hand or report the step unreachable.
- A copy of `apps/raycast` outside the monorepo with `npm ci`, so the published `teak-sdk` is used.

Steps:

- **Checks.** `bun run --cwd apps/raycast test`, `typecheck`, `lint`, `build`; in the copy `npx tsc --noEmit`, `npx ray build`, `bun test src/__tests__ --isolate`. `scripts/repo/generated-copies.test.ts` checks the generated tables (`bun run generate`).
- **API calls.** A Bun script outside the repo mocks `@raycast/api` (`environment.isDevelopment: true`, `getPreferenceValues` returning the key, stub `showToast` and `open`), sets `TEAK_DEV_API_URL` to `apiOrigin`, imports the copy's `src/lib/api.ts`, and calls each API function (`setCardArchived`, `searchCards`, `setCardDone`, `listFolders`, `addCardToFolder`, `createSmartFolder`, `refreshCard`, `runTagOperation`, `quickSaveCard`).
- **Proof** in `.agents/.state/verify/<run-id>/raycast/api-proof.txt`: an archived card shows only under `archived: "only"`; a `shuffleSeed` repeats its order; a smart folder refuses cards (`SMART_FOLDER`); `completedAt` sets and clears and `is:done` lists it; tag operations end `completed`; tags and note read back; tagging `Secret` sets `isHidden`.
- **End to end.** `bun run --cwd packages/tests e2e src/journey/19-raycast-claude.e2e.ts` makes Raycast's API-key calls through `teak-sdk` with its user agent: a `shuffleSeed` repeats its order, re-saving an archived link brings it back to the top (`resaved`, `wasArchived`), done on and off, a `secret` card hidden until `tag: "secret"`, a smart folder refusing cards (`SMART_FOLDER`, 409), and tag rename, merge and delete finishing.
- **Re-save.** Make the `resave` pack's cards by hand (no seed makes it) on a second account ([api-cli-mcp](./api-cli-mcp.md), **Re-save**). Mock `BrowserExtension.getTabs` (active tab `https://example.com/resave/045`, archived), `environment.canAccess` and `showToast`, log `fetch`es, and run the copy's `src/save-current-browser-tab.ts`: one `POST /v1/cards`, no `GET /v1/cards/duplicate`, toast "Already saved" / "Moved back from Archive" (then "Moved to the top"). `GET /v1/cards?limit=1` lists it first; `GET /v1/cards?q=resave/045` one card. `apps/raycast/src/__tests__/capture.test.ts` covers it.
- **Trash after a late favorite.** `apps/raycast/src/__tests__/cardsListCommand.test.tsx` covers it; live, Favorite (⌘F) then Move to Trash (⌃X) at once: still gone seconds later; Undo (⌘Z) restores it in place.
- **In the Raycast app.** `bun run --cwd apps/raycast dev` (signed-in Raycast; `bun run dev raycast` points it at the local Core Worker's `/api` via `TEAK_DEV_API_URL`). Open `raycast://extensions/praveenjuge/teak-raycast/<command>` (**Always Run Command** once). Send keys with `osascript -e 'tell application "System Events" to keystroke "k" using command down'` only while Raycast is frontmost. Capture with `screencapture -x -o -l<id>`, or `-R` for panels. A person finishes browser sign-in. Capture each `ray-ui` state.
- **Cleanup.** Restore seeded cards, delete your smart folder and saves.

## Gotchas

- The dev command leaves the extension in Raycast's development list until removed.
- In the monorepo `teak-sdk` resolves to the workspace, so missing published calls fail only in the copy.
- Bursts get "Too many requests"; a second Refresh Details within a minute answers 429.
- The packs pass the free 200-card limit: save on a second account.
