# Screenshots

One tool makes every store image and every docs image from the same
showcase library and meadow wallpaper (`wallpaper.jpg`). Run it as
`bun run screenshots <seed | store | docs> …` from the repository root
(`run.ts`); each step is also a plain script you can run with `bun`.

| Target | Makes | Folder |
| --- | --- | --- |
| `store` | App Store, Play, Raycast, Chrome Web Store and AMO images: a two-line headline over the wallpaper and a real capture of the app | `store/` |
| `docs` | Every docs image (1600 × 1000 WebP, a window on the wallpaper holding a web app capture or an HTML mock) and the home page's showcase captures | `docs/` |

## Shared

- The showcase cards, with sources and licenses, and the extra cards the
  docs Features shots need, are a set in `scripts/seed/cards.ts`; their files
  are in `scripts/seed/files/`. `bun run screenshots seed` is
  `bun run seed showcase`: it saves the set into the account of
  `TEAK_API_KEY` (`TEAK_API_URL` picks the backend) through the SDK. It
  reports what's missing; `--apply` adds it; `--refresh` trashes and re-adds
  the set so it leads; `--docs` (with `--apply`) also adds a folder, linked
  notes, a table and a highlighted Wikipedia article. Previews and AI tags
  take a minute.
- `lib.ts`: the repository paths, the browser (a scoped Effect resource) and `exec` for device tools; every step is an Effect program run with `runScript`. Both targets
  use `CHROME_PATH` if set, else Google Chrome on a Mac, else Playwright's
  Chromium.

## Store target

| Store | Raw captures | Final images |
| --- | --- | --- |
| Apple app, iPhone (`apple-iphone`) | `apps/apple/store/source/iphone/` | `apps/apple/store/screenshots/iphone/en-US/` (1320 × 2868) |
| Apple app, iPad (`apple-ipad`) | `apps/apple/store/source/ipad/` | `apps/apple/store/screenshots/ipad/en-US/` (2064 × 2752) |
| Apple app, Mac (`apple-mac`) | `apps/apple/store/source/mac/` | `apps/apple/store/screenshots/mac/en-US/` (2880 × 1800) |
| Play Store | `apps/android/store/source/` | `apps/android/store/listing/en-US/graphics/phone-screenshots/` (1080 × 1920) and `feature_graphic.png` (1024 × 500) |
| Raycast Store (`raycast`) | `store/source/raycast/` | `apps/raycast/metadata/` (2000 × 1250) |
| Chrome Web Store and Firefox AMO (`extension`) | `store/source/extension/` | `apps/extension/store-listing/images/` (1280 × 800, plus the 440 × 280 and 1400 × 560 promo tiles) |

Raw captures are committed, so a headline change is a re-render.

- `store/shots.ts`: every image in order with its headline, device and
  frame. Headlines must set in Allo in exactly two lines (`store/render.ts`
  fails otherwise): one short sentence, no line break, `keep()` around
  phrases that mustn't split.
- `store/capture.ts` (status bars, captures), `store/render.ts` (frame,
  compose, validate), `store/publish-apple.sh` (upload a set to App Store
  Connect).

To refresh them:

1. **Library.** With `TEAK_API_KEY` set to the showcase account's key, `bun run screenshots seed --apply`.
2. **Apps.** Sign in to the showcase account by hand (Claude can't type WorkOS passwords):
   - Apple: Release build of scheme `Teak` (production) on the iPhone 17 Pro Max and iPad Pro 13-inch simulators, and on the Mac at 1440 × 900 points with Appearance set to Light.
   - Android: `./gradlew :app:assembleRelease`, `zipalign` and `apksigner` with the debug keystore, on a Pixel 9 emulator (Android 17).
   - Raycast: `bun run dev raycast` against a local stack seeded with the showcase. Appearance Light.
3. **Status bars.** `bun run screenshots store capture prepare <apple-iphone|apple-ipad|android>`.
4. **Captures.** `bun run screenshots store capture <apple-iphone|apple-ipad|apple-mac|android> <name>` with the app on the right screen.
   - iPhone and iPad bring Teak to the front; `--as-is` captures another app's screen (the Safari share sheet).
   - Mac and Raycast capture a window by ID in the background; Mac `--window "Quick Capture"` for the panel (clicking needs the window on the current desktop). Raycast draws its "Main Window" only while a command is open; action panels and dropdowns don't show.
   - Extension: sign the installed extension in, open `chrome-extension://<id>/popup.html` in a background tab of a window whose active tab is the page to save, make it active, and capture `body` at 2x as `NN-*-popup.png`; capture the page at 1280 × 800 (2x) as `NN-*-page.png`; crop the reader shot to the web app's card dialog. Context menus, address-bar suggestions and the badge can't be captured.
5. **Render.** `bun run screenshots store render [apple-iphone apple-ipad apple-mac android raycast extension]` (`asc screenshots frame` for iPhone and iPad, a Pixel frame for Android, `asc screenshots validate` on Apple sets). Look at every image.
6. **Publish, only after approval.**
   - Apple: each release uploads the committed sets (`apps/apple/store/screenshots/README.md`). By hand: `bun run screenshots store publish apple-<iphone|ipad|mac> <version-id>` with the editable version from `asc versions list --app 6756574989`.
   - Play: each Android release publishes changed images ("Android" in `.agents/runbooks/releases.md`).
   - Raycast: ships with the next store release.
   - Extension: upload by hand to the Chrome Web Store (screenshots, promo tiles) and AMO (screenshots).

Tools: asc 5.14+, Koubou 0.20.0 (`pipx install koubou==0.20.0`, `kou setup-frames`), `axe` (`brew install cameroncooke/axe/axe`), Google Chrome, and for Android JDK 21 plus an Android 17 system image.

## Docs target

| Kind | What it shows | Made by |
| --- | --- | --- |
| `web`, `window` | The whole web app window | `docs/capture.ts` |
| `web`, `focus` | One part of it, such as an open card or a menu, with numbered markers when the page explains them | `docs/capture.ts` |
| `web`, `raw` | A bare capture for `apps/docs/public/home-showcase` | `docs/capture.ts` |
| `mock` | A terminal, chat, editor, browser, email or diagram | `docs/mocks.ts` |

- `docs/shots.ts`: every image, its alt text (as the page uses it), and
  `PAGES_WITHOUT_IMAGES`.
- `docs/capture.ts`: signs in to the local stack and captures web shots into
  `docs/.cache/`. `docs/mocks.ts`: HTML for every mock and diagram.
  `docs/render.ts`: frames and writes WebP. Mocks use Allo
  (`apps/docs/public/fonts`) and JetBrains Mono.
- `docs/shots.test.ts`: fails when a page lacks an image, an image is missing
  or stale, or alt text drifts from `docs/shots.ts`.

To refresh them:

1. **Stack.** `bun run dev --detach`. Captures sign in as the stack's account
   and show a made-up person (`alex@example.com`).
2. **Library.** Mint a key
   (`bun .agents/skills/verify-teak/scripts/api-key.ts mint`), set
   `TEAK_API_KEY` and `TEAK_API_URL`, then run
   `bun run screenshots seed --apply --docs`. Wait a minute for previews and
   AI tags.
3. **Connected app.** For the Security shots, run `teak login --no-browser`
   once against the same backend.
4. **Capture.** `bun run screenshots docs capture [name …]`.
5. **Render.** `bun run screenshots docs render [name …]`. Mocks need no
   stack; the WebMCP mock reuses the `library` capture.
6. **Check.** `bun test scripts/screenshots`, then look at every image before
   committing.

To add an image, add a shot to `docs/shots.ts`, its steps to `PREPARE` in
`docs/capture.ts` (for a web shot) or its HTML to `docs/mocks.ts`, render it,
and put it on the page with the shot's alt text:
`![<alt>](./images/<name>.webp)`, or `../images/` from a page in a group
folder.

Blog posts (`apps/docs/content/blog`) use the same pipeline: a blog shot sets
`out: BLOG_IMAGES` and a pastel gradient `backdrop`. Each post opens with a
cover named after its file and can show a docs image with
`../docs/images/<name>.webp`.
