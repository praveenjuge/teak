# Installed web app

Teak's web app installs from Chrome, Edge or Safari and opens on the library in its own window. In Chromium on Android or ChromeOS it is also a share target: text fills the composer (a link alone, or title, text and link on their own lines) and files go through the upload queue. Nothing is cached for offline use.

## Sub-features

- `web-install-manifest`: static `/manifest.webmanifest` (from `apps/web/src/lib/installFiles.ts`): name "Teak", scope "/", standalone, four icons, `share_target` to `/share`, light and dark `theme-color`.
- `web-install-worker`: static `/sw.js` (`Service-Worker-Allowed: /`, `no-cache`) handling only POST `/share`: files into cache `teak-share`, 303 to `/?compose=1&…&share=<id>`; entries expire after an hour.
- `web-install-share-text`: `title`, `text`, `url` fill the composer and leave the URL.
- `web-install-share-files`: installed, files upload at once; in a tab only after "Save" on "Save the shared file to Teak?" (sessionStorage `teak:pending-share` asks again on reload); missing files say "Shared files couldn't be found. Share them again."
- `web-install-share-fallback`: `/share` without a worker keeps the text, adds `share=missing` for files, never sends to sign-in first.
- `web-install-signed-out`: a signed-out share survives sign-in.

## How to get to it (user POV)

- Chrome or Edge: **Install Teak**; Safari: **File → Add to Dock**; iPhone: **Share → Add to Home Screen**. Android Chrome or ChromeOS: **Share** → **Teak**.

## Driving it with the e2e runner and curl

- `bunx e2e run src/web/install.e2e.ts` from `packages/tests`: manifest and icons, a text-and-PNG share (composer filled, URL cleaned, reload asks again, "Save", image card saved) and a signed-out share. `--video on` records to `.e2e/chromium/results/`.
- `curl -sI <web>/sw.js` shows the worker's headers; `curl -s -i -X POST -F text=hi -F files=@<png> <web>/share` shows the fallback's 303 to `/?compose=1&text=hi&share=missing`.
- A real share sheet needs an Android emulator with Chrome and HTTPS.

## Gotchas

- The Claude desktop app's browser doesn't register service workers; use the e2e runner's Chromium.
- Wait for `navigator.serviceWorker.controller` before posting a share.
- A form posted to `/share` from another origin still hits the worker.
