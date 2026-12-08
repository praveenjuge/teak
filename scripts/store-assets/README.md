# Store images

One pipeline makes every store's images: the meadow wallpaper, a two-line headline, and a real capture of the app showing a designer's library. Raw captures are committed, so a headline change is a re-render.

| Store | Raw captures | Final images |
| --- | --- | --- |
| Apple app, iPhone (`apple-iphone`) | `apps/apple/store/source/iphone/` | `apps/apple/store/screenshots/iphone/en-US/` (1320 × 2868) |
| Apple app, iPad (`apple-ipad`) | `apps/apple/store/source/ipad/` | `apps/apple/store/screenshots/ipad/en-US/` (2064 × 2752) |
| Apple app, Mac (`apple-mac`) | `apps/apple/store/source/mac/` | `apps/apple/store/screenshots/mac/en-US/` (2880 × 1800) |
| Play Store | `apps/android/store/source/` | `apps/android/store/listing/en-US/graphics/phone-screenshots/` (1080 × 1920) and `feature_graphic.png` (1024 × 500) |
| Raycast Store (`raycast`) | `scripts/store-assets/source/raycast/` | `apps/raycast/metadata/` (2000 × 1250) |
| Chrome Web Store and Firefox AMO (`extension`) | `scripts/store-assets/source/extension/` | `apps/extension/store-listing/images/` (1280 × 800, plus the 440 × 280 and 1400 × 560 promo tiles) |

## Files

- `shots.ts`: every image in order with its headline, device and frame. Headlines must set in Allo in exactly two lines (`render.ts` fails otherwise): one short sentence, no line break, `keep()` around phrases that mustn't split.
- `showcase.ts`, `seed/`: the showcase cards, with sources and licenses. `seed.ts` puts them at the top of the CLI's signed-in account.
- `capture.ts` (status bars, captures), `render.ts` (frame, compose, validate), `publish-apple.sh` (upload a set to App Store Connect), `wallpaper.jpg`.

## Refresh the images

1. **Library.** `bun run build:cli`, then `bun scripts/store-assets/seed.ts` (reports what's missing; `--apply` adds it; `--refresh` trashes and re-adds the set so it leads). Previews and AI tags take a minute.
2. **Apps.** Sign in to the showcase account by hand (Claude can't type WorkOS passwords):
   - Apple: Release build of scheme `Teak` (production) on the iPhone 17 Pro Max and iPad Pro 13-inch simulators, and on the Mac at 1440 × 900 points with Appearance set to Light.
   - Android: `./gradlew :app:assembleRelease`, `zipalign` and `apksigner` with the debug keystore, on a Pixel 9 emulator (Android 17).
   - Raycast: `bun run --cwd apps/raycast dev` uses the development deployment, so seed an account there. Appearance Light.
3. **Status bars.** `bun scripts/store-assets/capture.ts prepare <apple-iphone|apple-ipad|android>`.
4. **Captures.** `bun scripts/store-assets/capture.ts <apple-iphone|apple-ipad|apple-mac|android> <name>` with the app on the right screen.
   - iPhone and iPad bring Teak to the front; `--as-is` captures another app's screen (the Safari share sheet).
   - Mac and Raycast capture a window by ID in the background; Mac `--window "Quick Capture"` for the panel (clicking needs the window on the current desktop). Raycast draws its "Main Window" only while a command is open; action panels and dropdowns don't show.
   - Extension: sign the installed extension in, open `chrome-extension://<id>/popup.html` in a background tab of a window whose active tab is the page to save, make it active, and capture `body` at 2x as `NN-*-popup.png`; capture the page at 1280 × 800 (2x) as `NN-*-page.png`; crop the reader shot to the web app's card dialog. Context menus, address-bar suggestions and the badge can't be captured.
5. **Render.** `bun scripts/store-assets/render.ts [apple-iphone apple-ipad apple-mac android raycast extension]` (`asc screenshots frame` for iPhone and iPad, a Pixel frame for Android, `asc screenshots validate` on Apple sets). Look at every image.
6. **Publish, only after approval.**
   - Apple: each release uploads the committed sets (`apps/apple/store/screenshots/README.md`). By hand: `bash scripts/store-assets/publish-apple.sh apple-<iphone|ipad|mac> <version-id>` with the editable version from `asc versions list --app 6756574989`.
   - Play: each Android release publishes changed images ("Android" in `.agents/runbooks/releases.md`).
   - Raycast: ships with the next store release.
   - Extension: upload by hand to the Chrome Web Store (screenshots, promo tiles) and AMO (screenshots).

## Tools

asc 5.14+, Koubou 0.20.0 (`pipx install koubou==0.20.0`, `kou setup-frames`), `axe` (`brew install cameroncooke/axe/axe`), Google Chrome, and for Android JDK 21 plus an Android 17 system image.
