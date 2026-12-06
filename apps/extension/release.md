# Browser extension release

`.github/workflows/extension-release.yml` ships Chrome to the Chrome Web Store, Firefox to addons.mozilla.org (AMO), and both zips to the GitHub Release.

## Canonical release

1. Do the shared preparation in `../../.agents/runbooks/releases.md` and merge it to `main`. `Version Tag` creates `v<version>` and dispatches `Extension Release`.
2. Chrome job: builds the production zip, submits it, attaches `teak-extension-<version>-chrome.zip`. Firefox job: builds the zip and sources zip, runs `web-ext lint`, submits to AMO as listed with sources, attaches `teak-extension-<version>-firefox.zip` and `teak-extension-<version>-sources.zip`.
3. Done when the zips are on the GitHub Release and both stores accepted the submission. Review continues afterwards.

## Store listing and privacy

Listing text lives in `store-listing/<locale>.md` (English plus seven languages, named like `_locales`: `pt_BR`, `zh_CN`). Stores don't read it from the upload: paste changed languages into the Chrome dashboard (**Store listing**) and AMO (**Edit Product Page**). Chrome takes only the description; the summary comes from `public/_locales/<locale>/messages.json`. Never list site or brand names: Chrome rejects them as keyword spam.

Update disclosures in the release that changes what the extension sends:

- **Chrome, Privacy practices:** **Website content** (saved pages, text, files, and the saved page's rendered HTML, gzipped to `POST /v1/page-snapshots/upload` after password, hidden, one-time-code and payment-card fields are cleared) and **Web history** (signed in, the badge sends the active tab's address without `#fragment` to `GET /v1/cards/duplicate`). The `scripting` and host-access justification says it reads the page when you save. Changes here can lengthen review.
- **AMO:** `data_collection_permissions` in `wxt.config.ts` declares `websiteContent`, `browsingActivity` and `searchTerms`. Firefox sends no PostHog data, so no technical data.

## Recovery

- Rerun a job for transient failures; a job skips publishing when its zip is already on the Release, so one browser never resubmits the other.
- Anything needing a code or workflow fix ships as the next patch. Never move a tag or reupload a version number (AMO keeps every number it has seen).
- Frozen-lockfile failure: the version commit lacked the synced `bun.lock`; fix in the next patch.
- AMO lint error or rejection: fix what the message says, ship the next patch. If the job failed after AMO accepted the upload, rerun: "already exists" counts as done and assets reupload with `--clobber`.
- If AMO holds a version while Chrome ships, the next patch replaces it.

## Secrets

Chrome: `CHROME_EXTENSION_ID`, `CHROME_PUBLISHER_ID`, `CHROME_CLIENT_ID`, `CHROME_CLIENT_SECRET`, `CHROME_REFRESH_TOKEN` (generate with the Chrome Web Store upload tooling's current procedure). AMO: `AMO_JWT_ISSUER`, `AMO_JWT_SECRET` ("Manage API Keys" in the AMO Developer Hub, as the listing's owner; passed to `web-ext` as `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET`). Never print or commit them; if they leak or expire, revoke, recreate and update the secrets.

## AMO first listing (done once, by hand)

Each store's first upload is manual; automation (`web-ext sign --channel=listed --upload-source-code teak-extension-<version>-sources.zip --approval-timeout 0`) needs the item to exist.

1. Build from the tag as the workflow does, or download both Firefox zips from the Release:

   ```bash
   VITE_PUBLIC_CONVEX_URL=https://uncommon-ladybug-882.convex.cloud \
   VITE_PUBLIC_CONVEX_SITE_URL=https://uncommon-ladybug-882.convex.site \
   VITE_PUBLIC_API_URL=https://teakvault.com/api \
   bun run --cwd apps/extension zip:firefox
   ```

2. `npx web-ext@8 lint --source-dir apps/extension/.output/firefox-mv3` must show no errors (two `innerHTML` warnings come from React DOM).
3. Submit a new listed add-on ("On this site") with the Firefox zip, then the sources zip.
4. Listing: name, summary, description, categories, support `https://teakvault.com/docs/support`, privacy `https://teakvault.com/docs/privacy-policy`, the Chrome popup screenshots, slug `teak` (`https://addons.mozilla.org/firefox/addon/teak/`; if different, update `extension.mdx`, `AppsGrid.astro` and the AMO probe).
5. Paste the notes below into "Notes to Reviewer" with a production test account's email and password, kept only there and in the password manager.
6. After approval, smoke-test sign-in, a page save and address-bar search in a clean Firefox profile.

### Reviewer notes

> Teak is a monorepo. The sources zip holds the root manifests, `bun.lock`, the extension (`apps/extension`) and the workspace packages it imports (`packages/convex`, `packages/files-protocol`, `packages/sdk`).
>
> To build: install the Bun and Node versions pinned in the root `package.json` (`packageManager` and `engines.node`), then from the zip's root run
> `bun install --frozen-lockfile`, then
> `VITE_PUBLIC_CONVEX_URL=https://uncommon-ladybug-882.convex.cloud VITE_PUBLIC_CONVEX_SITE_URL=https://uncommon-ladybug-882.convex.site VITE_PUBLIC_API_URL=https://teakvault.com/api bun run --cwd apps/extension build:firefox`.
> The output in `apps/extension/.output/firefox-mv3` matches the uploaded package file for file.
>
> The same steps are public at https://teakvault.com/docs/extension#build-from-source.
>
> To test: click the Teak toolbar button and sign in with the test account below. The popup saves the open page; the context menu saves pages, images and selected text; typing `teak` and a space in the address bar searches the account's cards.
>
> When it saves a page (the popup, the save shortcut, or **Save Page**), the extension reads the page's rendered HTML with `scripting.executeScript`, clears password, hidden, one-time-code and payment-card fields, gzips it and uploads it to Teak, which keeps a private copy of the page for the account. It never runs on its own, and Save Text and image saves send no page content.
