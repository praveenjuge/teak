# Releases

Last reviewed: 2026-12-28

Each release starts with the shared preparation; merging it to `main` lets `Version Tag` run every product's workflow. A workflow that stops on a missing secret or setup step points to its section here. The `teak-release` skill gives the order for releasing everything at once.

## Shared preparation

From the repository root, with the next patch, or a new minor or major starting at 0:

```bash
bun run release:prepare <version>
```

It updates every versioned file (listed in `scripts/release/release-version.ts`), syncs `bun.lock` and `apps/raycast/package-lock.json`, then runs a frozen install and the lockstep validator. Commit the version-only diff as one change. After a partial failure, rerun with `--resume`.

By hand:

1. Set `version` in every `releaseManifestFiles` file and `MARKETING_VERSION` in every `appleVersionSources` file. Leave `CURRENT_PROJECT_VERSION`; the Apple workflow sets it.
2. `bun install` at the root; in `apps/raycast`, `npm install --package-lock-only --ignore-scripts --workspaces=false`.
3. `bun install --frozen-lockfile` and `bun --no-env-file scripts/release/release-version.ts lockstep <version>` must pass without changing files. Internal workspaces carry no `version`.
4. Commit it all together.

Once merged, `Version Tag` creates the tag and its GitHub Release, then dispatches each product's workflow on the tag without waiting. Rerunning it skips a product whose run is green or still going. If no run tagged main's version, start one: `gh workflow run version-tag.yml --ref main`. Never create or move tags by hand.

## Apple (iPhone, iPad, Mac)

`.github/workflows/apple-release.yml` ships iPhone, iPad and Mac builds to one App Store listing, "Teak: Save Inspirations". Its steps are in `scripts/ci/apple-release.ts` and `scripts/ci/apple/`.

App Store Connect app: `6756574989`

Bundle IDs: `com.praveenjuge.teak`, `com.praveenjuge.teak.share-extension`, `com.praveenjuge.teak.safari-extension`, `com.praveenjuge.teak.widgets`

App Group: `group.com.praveenjuge.teak`

### Apple release

1. Merge the shared preparation. `Version Tag` dispatches `platforms=ios`; the Mac follows once iOS is live.
2. The build leg (`xcode-27` runner) checks tag, versions, Xcode, asc and credentials, clears an older version stuck in review or rejected, and stops there on a dry run. Otherwise it reuses a manifest-proven `VALID` build or allocates a number above every iOS and macOS build (never below 90), signs all four bundles, archives scheme `Teak`, verifies the package and uploads dSYMs to PostHog.
3. The submit leg (one platform at a time) creates the version (`AFTER_APPROVAL`, metadata copied from the last one), applies `apps/apple/store/store.config.json` and the screenshots, and fills the age rating. `asc publish appstore --submit --confirm` uploads and submits (a reused build goes through `asc review submit`).
4. A proof pass waits for `WAITING_FOR_REVIEW` and writes `teak-apple-<ios|macos>-<version>-app-store.json` to the GitHub Release.

Release notes: `version.whatsNew` in `apps/apple/store/store.config.json` or the `release_notes` input. A platform's first version has none.

### Releasing the Mac

The platforms share one app info (age rating, review details), so iOS ships first. `Apple Release Status` (started by App Store Connect's webhook, and daily) starts the Mac release once per version, when iOS is Ready for Distribution. A failed Mac run isn't retried; rerun it (when GitHub has no free Mac, any Apple release starts itself again, up to 8 times):

```bash
gh workflow run apple-release.yml --ref main -f version=<version> -f platforms=macos -f dry_run=false
```

If the Mac can't wait for iOS review, once its build is uploaded: `asc review submit --app 6756574989 --version <version> --platform MAC_OS --latest --confirm`.

### App Store Connect webhook

The Apple app's webhook posts version state changes to `https://teakvault.com/api/app-store-connect/events`. The backend checks Apple's `x-apple-signature` with `APP_STORE_CONNECT_WEBHOOK_SECRET` and starts `Apple Release Status` on `main` (`source=app-store-connect`) with `GITHUB_RELEASE_DISPATCH_TOKEN`, a fine-grained token with Actions: write on this repository only. Without either secret the route answers 404 and only the daily run remains.

To set it up or rotate it, put both secrets on the backend ("Environment ownership" in `.agents/runbooks/operations.md`), then create or update the webhook with the same secret and event `APP_STORE_VERSION_APP_VERSION_STATE_UPDATED`, in App Store Connect (Users and Access, Integrations, Webhooks) or the API's `POST /v1/webhooks`. Send a test ping there and check its delivery answered 200.

### Apple dry run

```bash
version="$(node -p "require('./package.json').version")"
gh workflow run apple-release.yml --ref main -f "version=$version" -f platforms=ios -f dry_run=true
```

`platforms=macos` or `both` for the Mac. Builds and changes nothing.

### Apple recovery

- A failed leg opens or updates the `Apple release v<version>` issue with asc status, review doctor output and the rerun command. Rerun from the tag or a `main` that contains it:

  ```bash
  gh workflow run apple-release.yml --ref main -f version=<version> -f platforms=<ios|macos> -f dry_run=false
  ```

- Reruns reuse a build only when its manifest proves ID, number and digest; a version already in review or live stays read-only.
- Keep the concurrency group name `mobile-app-store-ios-<repository>`; it stops build-number allocation overlapping.

### Apple one-time setup

The workflow points here when one is missing.

- **PostHog:** `POSTHOG_PROJECT_TOKEN` (required, passed as `TEAK_POSTHOG_TOKEN`); `POSTHOG_CLI_API_KEY` and `POSTHOG_CLI_PROJECT_ID` for dSYMs (skipped with a warning without them).
- **Extension bundle IDs** (universal):

  ```bash
  asc bundle-ids create --identifier com.praveenjuge.teak.safari-extension --name "Teak Safari Extension" --platform UNIVERSAL
  asc bundle-ids create --identifier com.praveenjuge.teak.widgets --name "Teak Widgets" --platform UNIVERSAL
  ```

- **App Group:** in the developer portal (the API can't), enable App Groups on all four bundle IDs and assign `group.com.praveenjuge.teak`. Old profiles are replaced automatically.
- **Screenshots:** Apple needs an iPad 13" set before an iPad-capable build passes review.

### App Store screenshots

`apps/apple/store/screenshots/<iphone|ipad|mac>/en-US/` hold only the final PNGs in numbered order (`01-library.png`, …); `asc screenshots validate` rejects any other file, READMEs included. List the names in order under `screenshots.<iphone|ipad|mac>` in `apps/apple/store/store.config.json`; the release refuses a folder that doesn't match. iOS releases publish the iPhone and iPad sets, Mac releases the Mac set; empty sets are skipped. "Screenshots" below makes them.

The localized listings in `apps/apple/store/locales/` are applied by hand in App Store Connect; CI syncs only the en-US listing.

## Android

`.github/workflows/android-release.yml` submits the signed bundle to Google Play's internal track and to production at full rollout, live once Google approves.

App ID `com.praveenjuge.teak`. Version code is `major × 1,000,000 + minor × 1,000 + patch` (1.0.93 → 1000093).

### Android release

1. Do the shared preparation, with release notes in `whatsNew` of `apps/android/store/store.config.json` (500 characters max). Whatever it holds goes out every release until changed; empty sends a stock line.
2. Merge. **`build`** runs lint, unit tests and the signed bundle, checks the certificate, version code and PostHog's R8 mapping, and attaches `teak-android-<version>.aab` and the mapping to the GitHub Release (once per tag). **`publish`** sends that bundle, the listing text and changed images in one Play edit. `teak-android-<version>-play.json` on the Release proves both tracks serve it.
3. A failed run opens an `Android release v<version>` issue with Play's error and the rerun command; a later green run closes it.

Only the newest version ships: committing cancels any review in progress. Rerunning an older tag does nothing when production serves that code or higher.

**Listing:** `apps/android/store/store.config.json` is the `en-US` listing (title 30 characters, short description 80, full 4,000); images are in `apps/android/store/listing/en-US/graphics/`. The next release overwrites hand edits in Play Console.

**Dry run** (whole edit, then discarded; any branch, any version):

```bash
gh workflow run android-release.yml --ref <branch> -f version=<version> -f dry_run=true
```

**Rerun** an existing tag from `main` (must contain the tag). Add `-f release_notes="…"` to override `whatsNew`:

```bash
gh workflow run android-release.yml --ref main -f version=<version> -f dry_run=false
```

### Android one-time setup

A run missing one of these fails and points here.

1. **Play Console:** verified personal developer account with production access; app "Teak: Save Inspirations" with trader status declared and Terms of Service https://teakvault.com/docs/terms-of-service; managed publishing off.
2. **Upload key:** `~/.teak-android/teak-upload.jks`, alias `upload`, password in the login Keychain as `teak-android-upload-key`, both in the password manager (losing it means a Google upload-key reset). SHA-256 `5C:3E:DD:C4:BE:80:5D:6F:F6:CC:7E:38:A2:92:6A:AD:9E:55:86:10:A3:5E:18:ED:F6:A3:B8:47:93:1D:1C:11`. The gitignored `keystore.properties` in `apps/android` points local builds at it (`storeFile=/Users/<you>/.teak-android/teak-upload.jks`, `keyAlias=upload`).
3. **Play App Signing** is on. App signing SHA-256 `1D:91:49:74:38:43:74:CB:6D:AA:EF:53:FA:84:77:78:6F:F1:95:06:42:80:6F:2B:0E:25:A8:DF:81:A3:8C:BE`.
4. **Service account:** enable `androidpublisher.googleapis.com` in Google Cloud and create `teak-play-publisher` with no Cloud roles. In Play Console, Users and permissions, invite it for Teak only with: release to production, exclude devices, and use Play App Signing; release apps to testing tracks; manage store presence. Then:

   ```bash
   gh secret set PLAY_SERVICE_ACCOUNT_JSON -R praveenjuge/teak < ~/Downloads/<key>.json && trash ~/Downloads/<key>.json
   ```

5. **Build secrets:** `POSTHOG_PROJECT_TOKEN`, `POSTHOG_CLI_API_KEY`, `POSTHOG_CLI_PROJECT_ID` (shared with Apple), and:

   ```bash
   base64 -i ~/.teak-android/teak-upload.jks | tr -d '\n' | gh secret set ANDROID_UPLOAD_KEYSTORE_BASE64 -R praveenjuge/teak
   security find-generic-password -s teak-android-upload-key -w | gh secret set ANDROID_UPLOAD_KEYSTORE_PASSWORD -R praveenjuge/teak
   ```

### Android recovery

- **"The caller does not have permission"** / 403: a missing permission above, or the invitation isn't accepted.
- **`invalid_grant`:** the `PLAY_SERVICE_ACCOUNT_JSON` key was deleted or rotated; make a new one.
- **Can't be sent for review:** an App content declaration is stale (Data safety, trader status, target audience). Fix it, rerun.
- **"Version code … has already been used"** or **Google rejects the update:** fix what's named and ship the next patch.
- **"PostHog has no uploaded R8 mapping …":** check `POSTHOG_CLI_API_KEY` still has error-tracking write on `POSTHOG_CLI_PROJECT_ID`, then rerun the failed jobs.
- **"The bundle is signed with …, not the upload key":** check `ANDROID_UPLOAD_KEYSTORE_BASE64` and its password.

### Play Console answers

Answers for Play Console's App content forms (Policy and programs → App content). Update this section and the form together when the app collects something new. The `apps/android/store/listing/<locale>/listing.json` translations are applied by hand; CI syncs only en-US.

- **App details:** Teak: Save Inspirations; English (United States); App; Free; Productivity. Tags: Productivity, Notebook, Art & design, Audio recorder, Personal assistant. Contact hello@praveenjuge.com, website https://teakvault.com, privacy policy https://teakvault.com/docs/privacy-policy.
- **Ads, news app:** no.
- **App access:** "All or some functionality is restricted", with one instruction and no username or password, named "Create a free account": "Tap Continue with Google and pick any Google account, or tap Register with Email, to create a free Teak account. The library then opens. Use the Add tab to save a note or link, record a voice memo or upload a photo. Share a link to Teak from Chrome to test the share sheet. Settings has Delete Account." If Google insists on a demo account, put its credentials only in the form.
- **Content rating (IARC):** category Utility, Productivity, Communication, or Other; no violence, sexuality, language, controlled substances or gambling; no user content shared with other users; no location sharing; no digital purchases (Pro is bought on the web).
- **Target audience:** 18 and over; doesn't appeal to children.
- **Account deletion:** in the app, Settings, Delete Account (type "delete account"); on the web, https://teakvault.com/app, Settings, Delete account; Data safety link https://teakvault.com/docs/delete-account. The account, sign-in details, cards, tags, files and linked PostHog data go within the privacy policy's 30 days.

#### Data safety

Collects data: yes. Encrypted in transit: yes. Deletion on request: yes, in the app and on the web. Shared with third parties: none (WorkOS, Cloudflare and PostHog are service providers). Processed ephemerally: no.

| Data types collected | Optional | Purposes |
| --- | --- | --- |
| Name | No | Account management |
| Email address, User IDs | No | Account management, App functionality, Analytics |
| Photos, Videos, Voice or sound recordings, Other audio files, Files and docs, Other user-generated content (notes, links, tags) | Yes | App functionality |
| App interactions, Device or other IDs | No | Analytics |
| Crash logs, Diagnostics | No | Analytics (stability) |

PostHog handles the analytics rows, linked to the account ID and a random pre-sign-in install ID.

Not collected: location, contacts, calendar, messages, health, financial info, web browsing history, search history (searches aren't stored), installed apps, advertising or hardware IDs.

#### Permissions to declare

- **`RECORD_AUDIO`:** only when recording a voice memo.
- **`CAMERA`:** only when taking a photo from the Add screen.
- **`POST_NOTIFICATIONS`:** once before the first upload, to show upload progress.
- **`FOREGROUND_SERVICE_DATA_SYNC`:** uploads a file the person chose, with a visible notification. In the form the task is Network processing, "Other" (uploading or downloading), and the video is https://drive.google.com/file/d/1MYtPMeRMwYtlkYT1I_jqqHndZHfCRxPA/view (in hello@praveenjuge.com's Drive). Re-record it if the upload flow changes.

Tablet screenshots (7-inch and 10-inch) are still to come.

## Browser extension

`.github/workflows/extension-release.yml` ships Chrome to the Chrome Web Store, Firefox to addons.mozilla.org (AMO), and both zips to the GitHub Release.

### Extension release

1. Merge the shared preparation; `Version Tag` dispatches `Extension Release`.
2. The Chrome job builds and submits the zip; the Firefox job builds the zip and sources zip, runs `web-ext lint` and submits to AMO as listed. Both attach their zips to the GitHub Release.
3. Done when the zips are there and both stores accepted the submission. Review continues afterwards.

### Extension listing and privacy

Listing text for every language is in `apps/extension/store-listing/listing.md`; paste changes into the stores by hand. Never list site or brand names: Chrome rejects them as keyword spam.

Update disclosures in the release that changes what the extension sends:

- **Chrome, Privacy practices:** **Website content** (saved pages, text, files, and the saved page's rendered HTML, gzipped to `POST /v1/page-snapshots/upload` after password, hidden, one-time-code and payment-card fields are cleared) and **Web history** (signed in, the badge sends the active tab's address without `#fragment` to `GET /v1/cards/duplicate`). The `scripting` and host-access justification says it reads the page when you save. Changes here can lengthen review.
- **AMO:** `data_collection_permissions` in `apps/extension/wxt.config.ts` declares `websiteContent`, `browsingActivity` and `searchTerms`. Firefox sends no PostHog data, so no technical data.

### Extension recovery

- Rerun a job for transient failures; a job skips publishing when its zip is already on the Release, so one browser never resubmits the other.
- Anything needing a fix (code, workflow, `bun.lock`, an AMO lint error or rejection) ships as the next patch. Never move a tag or reupload a version number: AMO keeps every number it has seen.
- If the job failed after AMO accepted the upload, rerun: "already exists" counts as done.

### Extension secrets

Chrome: `CHROME_EXTENSION_ID`, `CHROME_PUBLISHER_ID`, `CHROME_CLIENT_ID`, `CHROME_CLIENT_SECRET`, `CHROME_REFRESH_TOKEN` (generate with the Chrome Web Store upload tooling's current procedure). AMO: `AMO_JWT_ISSUER`, `AMO_JWT_SECRET` ("Manage API Keys" in the AMO Developer Hub, as the listing's owner; passed to `web-ext` as `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET`). Never print or commit them; if they leak or expire, revoke, recreate and update the secrets.

### AMO first listing

Done by hand; the slug is `teak` (`https://addons.mozilla.org/firefox/addon/teak/`; if it changes, update `extension.mdx`, `AppsGrid.astro` and the AMO probe). "Notes to Reviewer" holds the text below plus a production test account, kept only there and in the password manager.

#### AMO reviewer notes

> Teak is a monorepo. The sources zip holds the root manifests, `bun.lock`, the extension (`apps/extension`) and the workspace packages it imports (`packages/shared`, `packages/sdk`).
>
> To build: install the Bun and Node versions pinned in the root `package.json` (`packageManager` and `engines.node`), then from the zip's root run
> `bun install --frozen-lockfile`, then
> `VITE_PUBLIC_API_URL=https://teakvault.com/api bun run --cwd apps/extension build:firefox`.
> The output in `apps/extension/.output/firefox-mv3` matches the uploaded package file for file.
>
> The same steps are public at https://teakvault.com/docs/extension#build-from-source.
>
> To test: click the Teak toolbar button and sign in with the test account below. The popup saves the open page; the context menu saves pages, images and selected text; typing `teak` and a space in the address bar searches the account's cards.
>
> When it saves a page (the popup, the save shortcut, or **Save Page**), the extension reads the page's rendered HTML with `scripting.executeScript`, clears password, hidden, one-time-code and payment-card fields, gzips it and uploads it to Teak, which keeps a private copy of the page for the account. It never runs on its own, and Save Text and image saves send no page content.

## CLI, SDK and MCP Registry

### CLI and SDK

`Version Tag` dispatches `.github/workflows/npm-release.yml`: `sdk` installs the packed tarball in a project outside the monorepo before publishing it, `cli` publishes `teak-cli` (binary `teak`), and `mcp-registry` is below. Each skips a version already published, so rerunning a tag retries only what's missing. Check with `npm view teak-sdk@<version> version` and `npm view teak-cli@<version> version`. `-f dry_run=true` from any branch runs everything but the publishes.

Both publish through npm trusted publishing (OIDC) for `praveenjuge/teak`, workflow `npm-release.yml`; GitHub holds no npm token. To change the workflow file, Praveen runs, from a logged-in npm 11.15+ with 2FA, for each package: `npm trust list <pkg>`, `npm trust revoke <pkg> --id=<id>`, then `npm trust github <pkg> --file npm-release.yml --repo praveenjuge/teak --allow-publish --yes`. A new trust setting expires unless it publishes within 2 days, so do it just before a release. A new package needs its first publish from a local npm login ([npm trust](https://docs.npmjs.com/cli/v11/commands/npm-trust/)).

### MCP Registry and Claude directory

`server.json` registers `com.teakvault/mcp` in the MCP Registry, verified by a DNS record on `teakvault.com`. The `mcp-registry` job of `npm-release.yml` publishes each tag; check `https://registry.modelcontextprotocol.io/v0/servers/com.teakvault%2Fmcp/versions/<version>`.

One-time setup (done): an Ed25519 key (`openssl genpkey -algorithm Ed25519 -out key.pem`) kept only in the password manager; TXT record `v=MCPv1; k=ed25519; p=<public key>` on apex `teakvault.com`, with the key from `openssl pkey -in key.pem -pubout -outform DER | tail -c 32 | base64`; and the seed as `MCP_PRIVATE_KEY`:

```bash
openssl pkey -in key.pem -outform DER | tail -c 32 | xxd -p -c 64 | gh secret set MCP_PRIVATE_KEY -R praveenjuge/teak
```

By hand, with `mcp-publisher` from the registry's releases:

```bash
PRIVATE_KEY="$(openssl pkey -in key.pem -outform DER | tail -c 32 | xxd -p -c 64)"
mcp-publisher login dns --domain teakvault.com --private-key "$PRIVATE_KEY"
mcp-publisher publish
```

### Claude directory

Teak has two paired listings, managed by Praveen at <https://claude.ai/directory/manage>: the MCP connector (`https://teakvault.com/mcp`) and the plugin (`plugins/teak`, mirrored to `praveenjuge/teak-plugin`). Listing text and screenshots are changed in the portal. Escalations: `mcp-review@anthropic.com` (connector), `directory@anthropic.com` (plugin or listing ownership).

#### Updating the connector

Tool changes sync from the server. When tools, sign-in or the card view change:

1. Keep what review checked: every tool has a `title` and `readOnlyHint`/`destructiveHint` (`packages/api/src/mcp/catalog.ts`), deletes need `confirm: true`, names stay under 64 characters, and the card view (`ui://teak/cards.html`) makes no network requests and allows images from `files.teakvault.com` only.
2. Check OAuth discovery still advertises Client ID Metadata Documents, `none` token auth, PKCE `S256` and a `registration_endpoint`:

   ```bash
   curl -s "$(curl -s https://teakvault.com/.well-known/oauth-protected-resource/mcp | jq -r '.authorization_servers[0]')/.well-known/oauth-authorization-server" \
     | jq '{client_id_metadata_document_supported, token_endpoint_auth_methods_supported, code_challenge_methods_supported, registration_endpoint}'
   ```

3. Add `https://teakvault.com/mcp` as a custom connector in a Claude organization, sign in, and call each tool family. The card view must render for search, get, list favorites and create. Repeat in Claude Code (`claude mcp add --transport http teak https://teakvault.com/mcp`) and the MCP Inspector.
4. If reviewers need to sign in again, reseed their production account with `TEAK_API_KEY=... bun run seed demo --apply` (safe to re-run; revoke the key afterwards).

#### Updating the plugin

- Edit it only in `plugins/teak`; its `version` moves with every release. Check it with `claude plugin validate ./plugins/teak`.
- `.github/workflows/claude-plugin-sync.yml` pushes it to the mirror on every `main` push that touches it (deploy key `TEAK_PLUGIN_DEPLOY_KEY`), and the directory picks it up from there. A hand push to the mirror breaks the next sync: reset the mirror to the split, don't force it from the workflow.

## ChatGPT and Codex

### Build and test

`bun run plugin:openai` builds `dist/openai/teak.zip`, the only file to upload, from the Claude plugin. Listing copy, review cases and OAuth settings are in `scripts/repo/openai-plugin.ts`.

Run `bun test scripts/repo/openai-plugin.test.ts scripts/repo/claude-plugin.test.ts`, check the [local install](../skills/verify-teak/features/backend.md) and sign in to Teak in a new Codex session. In ChatGPT developer mode, connect `https://teakvault.com/mcp` with OAuth.

### Prepare the reviewer library

1. Sign up at <https://teakvault.com/app> with an empty dedicated inbox alias and a unique password, kept in a password manager. A fresh browser must sign in with only the email and password; if it needs an inbox code, SSO or MFA, resolve that before submitting.
2. In that account, create a temporary key under Settings → Integrations → API keys. In zsh, keep it out of the history. The dry run must show an empty demo library before you type yes:

   ```zsh
   (
     read -rs 'TEAK_API_KEY?Reviewer key: '
     echo
     export TEAK_API_KEY
     bun run seed demo --api https://teakvault.com/api || exit 1
     read 'answer?Seed this reviewer account? Type yes: '
     [[ "$answer" == yes ]] || exit 0
     bun run seed demo --api https://teakvault.com/api --apply &&
       bun run seed demo --api https://teakvault.com/api
   )
   ```

3. Revoke the key even if seeding failed. The last run must report no missing cards. Verify the eight cases from the ZIP in fresh conversations. Supply the login only in the dashboard's private reviewer fields.

### Recording script

About 90 seconds on the demo library, with credentials, account menus and other tabs hidden, showing real responses and approvals:

1. ChatGPT desktop: “Find the cards tagged typography in Teak.” Open a result, then “What did I write on my Dieter Rams link in Teak?”
2. “Save this note in Teak with the tag redesign: Compare the two navigation drafts on Friday.” Approve it and show the card.
3. Codex: “Show my five most recent Teak cards.” The new note is there.
4. ChatGPT mobile: “Which links have I starred in Teak?” Open one.
5. Ask to delete the Friday note, show the confirmation and decline.

Test the recording link signed out, then remove the sample note.

### Submit

1. Use the verified personal organization and an eligible project in the [Plugins dashboard](https://platform.openai.com/plugins). Check for an existing Teak submission first. Select remote MCP and review the imported listing, cases and release notes.
2. The owner verifies the domain at `https://teakvault.com/.well-known/openai-apps-challenge` using the portal's exact text. Complete OAuth, then scan the live tools once server changes have shipped, and check every tool hint against the live behavior.
3. Add the recording URL and private demo login. The owner reviews publication settings, availability and legal attestations. Publishing after approval is a separate decision.

See [submission](https://developers.openai.com/plugins/deploy/submission), [validation](https://developers.openai.com/plugins/deploy/submission-errors) and [guidelines](https://developers.openai.com/plugins/app-guidelines).

## Screenshots

`bun run screenshots <seed | store | docs | tour> …` makes every store and docs image from one showcase library and wallpaper (`scripts/screenshots/`).

### Shared

`bun run screenshots seed` saves the showcase set (`scripts/seed/cards.ts`) into the account of `TEAK_API_KEY` (`TEAK_API_URL` picks the backend). It reports what's missing; `--apply` adds it; `--refresh` trashes and re-adds the set so it leads; `--docs` (with `--apply`) adds what the docs shots need. Previews and AI tags take a minute.

### Tour target

`bun run screenshots tour record` films a new account's library on the local stack and prints the length: put it in `duration` in `apps/backend/src/backend/background/onboardingCards.ts`. The film shows the tour's own thumbnail, so after a change to the library's look run it twice.

### Store target

| Store | Raw captures | Final images |
| --- | --- | --- |
| Apple app, iPhone (`apple-iphone`) | `apps/apple/store/source/iphone/` | `apps/apple/store/screenshots/iphone/en-US/` (1320 × 2868) |
| Apple app, iPad (`apple-ipad`) | `apps/apple/store/source/ipad/` | `apps/apple/store/screenshots/ipad/en-US/` (2064 × 2752) |
| Apple app, Mac (`apple-mac`) | `apps/apple/store/source/mac/` | `apps/apple/store/screenshots/mac/en-US/` (2880 × 1800) |
| Play Store (`android`) | `apps/android/store/source/` | `apps/android/store/listing/en-US/graphics/` (phones 1080 × 1920, `feature_graphic.png` 1024 × 500, `icon.png` 512 × 512) |
| Raycast Store (`raycast`) | `store/source/raycast/` | `apps/raycast/metadata/` (2000 × 1250) |
| Chrome Web Store and Firefox AMO (`extension`) | `store/source/extension/` | `apps/extension/store-listing/images/` (1280 × 800, promo tiles 440 × 280 and 1400 × 560) |

Raw captures are committed, so a headline change is a re-render. Headlines are in `scripts/screenshots/store/shots.ts` and must set in exactly two lines, with `keep()` around phrases that mustn't split.

1. **Library.** Seed the showcase account with `--apply`.
2. **Apps.** Sign in to it by hand (Claude can't type WorkOS passwords):
   - Apple: Release build of scheme `Teak` on the iPhone 17 Pro Max and iPad Pro 13-inch simulators, and on the Mac at 1440 × 900 points, Appearance Light.
   - Android: `./gradlew :app:assembleRelease`, `zipalign` and `apksigner` with the debug keystore, on a Pixel 9 emulator (Android 17).
   - Raycast: `bun run dev raycast` against a local stack seeded with the showcase, Appearance Light.
3. **Status bars.** `bun run screenshots store capture prepare <apple-iphone|apple-ipad|android>`.
4. **Captures.** `bun run screenshots store capture <apple-iphone|apple-ipad|apple-mac|android> <name>` with the app on the right screen.
   - iPhone and iPad: `--as-is` captures another app's screen (the Safari share sheet). Mac: `--window "Quick Capture"` for the panel.
   - Raycast draws its "Main Window" only while a command is open; action panels and dropdowns don't show.
   - Extension: open `chrome-extension://<id>/popup.html` in a background tab of a window whose active tab is the page to save, make it active, and capture `body` at 2x as `NN-*-popup.png` and the page at 1280 × 800 (2x) as `NN-*-page.png`. The reader shot is the docs capture (`bun run screenshots docs capture reader`). Context menus, address-bar suggestions and the badge can't be captured.
5. **Render.** `bun run screenshots store render [target …]`. Look at every image.
6. **Publish, only after approval.** Apple and Android releases upload the committed sets, and Raycast's ship with its next store release. By hand for Apple: `bun run screenshots store publish apple-<iphone|ipad|mac> <version-id>`, with the version from `asc versions list --app 6756574989`. The extension's are uploaded by hand to both stores.

Tools: asc 5.14+, Koubou 0.20.0 (`pipx install koubou==0.20.0`, `kou setup-frames`), `axe` (`brew install cameroncooke/axe/axe`), Google Chrome, and for Android JDK 21 plus an Android 17 system image.

### Docs target

`scripts/screenshots/docs/shots.ts` lists every image with its alt text, `capture.ts` beside it takes the web app shots, `mocks.ts` holds the HTML for terminals, chats and diagrams, and `render.ts` frames them.

1. **Stack.** `bun run dev --detach`. Captures show a made-up person.
2. **Library.** Mint a key (`bun .agents/skills/verify-teak/scripts/api-key.ts mint`), set `TEAK_API_KEY` and `TEAK_API_URL`, and seed with `--apply --docs`.
3. **Connected app.** For the Security shots, run `teak login --no-browser` once against the same backend.
4. **Capture and render.** `bun run screenshots docs capture [name …]`, then `bun run screenshots docs render [name …]`. Mocks need no stack; the WebMCP mock reuses the `library` capture. `bun run screenshots docs apps-page` then cuts the pictures on teakvault.com/apps out of the store captures and docs images.
5. **Check.** `bun test scripts/screenshots`, then look at every image.

To add an image, add its shot, its steps in `PREPARE` (`capture.ts`) or its HTML (`mocks.ts`), render it, and put `![<alt>](./images/<name>.webp)` on the page with the shot's alt text (`../images/` from a group folder). A blog shot sets `out: BLOG_IMAGES` and a pastel gradient `backdrop`; each post opens with a cover named after its file.
