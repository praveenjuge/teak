# Releases

Last reviewed: 2026-12-10

One runbook for every product. Each release starts with the shared preparation; merging it to `main` lets `Version Tag` run every product's workflow. Workflows that stop on a missing secret or setup step point to the matching section here. The `teak-release` skill gives the order and lessons for releasing everything at once.

## Shared preparation

Every release starts from one version change, from the repository root. It must be the next patch, or a new minor or major starting at 0 (`nextRelease` in `scripts/release/release-version.ts`); Version Tag checks the same rule:

```bash
bun run release:prepare <version>
```

It updates every versioned file (listed once in `scripts/release/release-version.ts`: `releaseManifestFiles`, the `package.json` of each workspace that ships or labels a deployed build (`releasedPackageFiles`) plus the Safari, MCP Registry and Claude plugin manifests, and `appleVersionSources`), syncs `bun.lock` and `apps/raycast/package-lock.json`, then runs a frozen install and the lockstep validator. Commit the version-only diff as one change. After a partial failure, rerun with `--resume`.

Manual fallback:

1. Set `version` in every `releaseManifestFiles` file, and `MARKETING_VERSION` in every `appleVersionSources` file. Leave `CURRENT_PROJECT_VERSION`; the Apple workflow sets it.
2. `bun install` at the root; in `apps/raycast`, `npm install --package-lock-only --ignore-scripts --workspaces=false`.
3. At the root, `bun install --frozen-lockfile` and `bun --no-env-file scripts/release/release-version.ts lockstep <version>` must pass without changing files. The validator also fails if an internal workspace (one not in `releasedPackageFiles`) has a `version`: internal workspaces carry none.
4. Commit every manifest, Apple version source and both lockfiles together.

Once merged, `Version Tag` creates the tag and its GitHub Release (`bun --no-env-file scripts/release/github-release.ts create`), then dispatches each product's release workflow on the tag without waiting for it (rerunning Version Tag skips a product whose run is green or still going); never create or move tags by hand. Product workflows wait up to 10 minutes for the Release (`github-release.ts wait`); one dispatched for an older tag without a Release fails with the command to create it. Release waits share `pollUntil` in `scripts/release/release-cli.ts`.

Release workflows install the repository's packages (`.github/actions/setup-bun` with `install: "true"`) and run the release scripts with `bun --no-env-file`. The scripts are Effect programs (`runScript` in `scripts/lib/runtime.ts`), like the rest of `scripts/`.

## Apple (iPhone, iPad, Mac)

`.github/workflows/apple-release.yml` ships iPhone, iPad and Mac builds to one App Store listing, "Teak: Save Inspirations". Merging a lockstep patch bump to `main` is the only manual step. Each step runs `scripts/ci/apple-release.ts` (logic in `scripts/ci/apple/`, which also holds the team ID, bundle IDs and minimum build number); `apple-release-status.yml` runs its `status` step.

App Store Connect app: `6756574989`

Bundle IDs: `com.praveenjuge.teak`, `com.praveenjuge.teak.share-extension`, `com.praveenjuge.teak.safari-extension`, `com.praveenjuge.teak.widgets`

App Group: `group.com.praveenjuge.teak`

### Apple release

1. Do the shared preparation above (it moves `MARKETING_VERSION` and the Safari extension manifest too) and merge to `main`.
2. `Version Tag` creates `v<version>` and dispatches `platforms=ios`; the Mac follows once iOS is live.
3. The build leg (`xcode-27` runner, `apps/apple/scripts/select-xcode.sh`) checks tag, versions, Xcode, asc and credentials, clears an older version stuck in review or rejected, and stops there on a dry run. Otherwise it reuses a manifest-proven `VALID` build or allocates a number above every iOS and macOS build (never below 90), signs all four bundles with App Store profiles carrying the App Group, archives scheme `Teak`, verifies the package, and uploads dSYMs to PostHog.
4. The submit leg (one platform at a time) prepares the version: creates it (`AFTER_APPROVAL`, metadata copied from the last version), carries review details forward, applies `apps/apple/store/store.config.json` and the screenshots with `apps/apple/scripts/apply-store-metadata.sh`, and fills the age-rating fields. Then `asc publish appstore --submit --confirm` uploads the package, waits for `VALID`, attaches it and submits (a reused build goes through `asc review submit`).
5. A proof pass waits for `WAITING_FOR_REVIEW` and writes `teak-apple-<ios|macos>-<version>-app-store.json` to the GitHub Release.

Release notes: `version.whatsNew` in `apps/apple/store/store.config.json` or the `release_notes` input. A platform's first version has no What's New.

### Releasing the Mac

The platforms share one app info (age rating, review details), so iOS ships first; `Apple Release Status` (started by App Store Connect's webhook on each version state change, and daily) starts the Mac release from `main` once that version is Ready for Distribution on iOS, once per version. A failed Mac run isn't retried; rerun it:

```bash
gh workflow run apple-release.yml --ref main -f version=<version> -f platforms=macos -f dry_run=false
```

If the Mac can't wait for iOS review, once its build is uploaded: `asc review submit --app 6756574989 --version <version> --platform MAC_OS --latest --confirm`.

### App Store Connect webhook

The Apple app's webhook posts version state changes to `https://teakvault.com/api/app-store-connect/events`. The Core Worker checks Apple's `x-apple-signature` with `APP_STORE_CONNECT_WEBHOOK_SECRET` and starts `Apple Release Status` on `main` (`source=app-store-connect`) with `GITHUB_RELEASE_DISPATCH_TOKEN`, a fine-grained token with Actions: write on this repository only. Without either secret the route answers 404 and only the daily run remains.

To set it up or rotate it, put both secrets on the Core Worker ("Environment ownership" in `.agents/runbooks/operations.md`), then create or update the webhook with the same secret and event `APP_STORE_VERSION_APP_VERSION_STATE_UPDATED`, in App Store Connect (Users and Access, Integrations, Webhooks) or the API's `POST /v1/webhooks`. Send a test ping there and check its delivery answered 200.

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

`apps/apple/store/screenshots/<iphone|ipad|mac>/en-US/` hold only the final PNGs in numbered order (`01-library.png`, …); `asc screenshots validate` rejects any other file, READMEs included. Sets: iPhone 6.9" (`APP_IPHONE_67`, 1320 × 2868), iPad 13" (`APP_IPAD_PRO_3GEN_129`, 2064 × 2752), Mac (`APP_DESKTOP`, 2880 × 1800). List the file names in order under `screenshots.<iphone|ipad|mac>` in `apps/apple/store/store.config.json`; the release refuses a folder that doesn't match. `apply-store-metadata.sh` replaces each set with `scripts/screenshots/store/publish-apple.sh` and waits until App Store Connect holds the exact files: iOS releases publish iPhone and iPad, Mac releases the Mac set. Empty sets are skipped. "Screenshots" below makes them.

The localized listings in `apps/apple/store/locales/` are applied by hand in App Store Connect; CI syncs only the en-US listing.

## Android

Merging the lockstep version change to `main` is the only release step. `Version Tag` creates `v<version>`, and `.github/workflows/android-release.yml` submits the signed bundle to Google Play's internal track and production at full rollout; production goes live when Google approves.

App ID `com.praveenjuge.teak`. Version code is `major × 1,000,000 + minor × 1,000 + patch` (1.0.93 → 1000093).

### Android release

1. Do the shared preparation above, with release notes in `whatsNew` of `apps/android/store/store.config.json` (500 characters max). Empty sends "Small fixes and polish to keep saving and organizing your ideas smooth and reliable."; whatever it holds goes out every release until changed.
2. Merge. **`build`** runs lint, unit tests and the signed bundle, uploads the R8 mapping to PostHog, checks the upload certificate, version code and that PostHog holds the mapping for the bundle's map ID, and attaches `teak-android-<version>.aab` and the mapping to the GitHub Release (once per tag; reruns reuse it). **`publish`** takes that exact bundle and, in one Play edit, uploads it and the mapping, syncs listing text and images, points both tracks at the version code with the notes, validates and commits. `teak-android-<version>-play.json` on the Release proves both tracks serve it.
3. A failed run opens an `Android release v<version>` issue with Play's error and the rerun command; a later green run closes it.

Only the newest version ships: committing cancels any review in progress (`changesInReviewBehavior=CANCEL_IN_REVIEW_AND_SUBMIT`). Rerunning an older tag does nothing when production serves that code or higher.

**Listing:** `apps/android/store/store.config.json` is the `en-US` listing (title 30 characters, short description 80, full 4,000, `whatsNew`); images live in `apps/android/store/listing/en-US/graphics/` (from `scripts/screenshots`). Image sets are replaced only when their files change. The next release overwrites hand edits in Play Console.

**Dry run** (whole edit, then discarded; any branch, any version; summary diffs against Play):

```bash
gh workflow run android-release.yml --ref <branch> -f version=<version> -f dry_run=true
```

**Rerun** an existing tag from `main` (must contain the tag); if production already serves it, only the proof is retried. Add `-f release_notes="…"` to override `whatsNew`:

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

Answers for Play Console's App content forms (Policy and programs → App content). Update them and the form together when the app collects something new. The `apps/android/store/listing/<locale>/listing.json` translations are applied by hand; CI syncs only en-US.

Answers for Play Console's App content forms (Policy and programs → App content). Update this file and the form together when the app collects something new.

#### App details

- **App name:** Teak: Save Inspirations
- **Default language:** English (United States)
- **App or game:** App
- **Free or paid:** Free
- **Category:** Productivity
- **Tags (Store settings, set by hand):** Productivity, Notebook, Art & design, Audio recorder, Personal assistant
- **Contact email:** hello@praveenjuge.com
- **Website:** https://teakvault.com
- **Privacy policy:** https://teakvault.com/docs/privacy-policy

#### Ads

No ads.

#### App access

Anyone can sign up free in the app, so reviewers need no demo account. Choose "All or some functionality is restricted" and add one instruction with no username or password:

- **Name:** Create a free account
- **Instructions:** "Tap Continue with Google and pick any Google account, or tap Register with Email, to create a free Teak account. The library then opens. Use the Add tab to save a note or link, record a voice memo or upload a photo. Share a link to Teak from Chrome to test the share sheet. Settings has Delete Account."

If Google insists, create a demo account by email sign-up on teakvault.com, add a few cards, and enter its credentials only in the form.

#### Content rating

IARC questionnaire:

- Category: Utility, Productivity, Communication, or Other.
- Violence, sexuality, language, controlled substances and gambling: none.
- User-generated content shared with other users: no. Cards are private to their owner.
- Shares the user's location: no.
- Digital purchases: no. The Pro plan is bought on the web, not in the app.

#### Target audience

- **Age groups:** 18 and over.
- **Appeals to children:** no.

#### News app

No.

#### Account deletion

- **In the app:** Settings, Delete Account. It asks you to type "delete account" to confirm.
- **On the web:** https://teakvault.com/app, Settings, Delete account.
- **Deletion link for the Data safety form:** https://teakvault.com/docs/delete-account.
- **What happens:** the account, sign-in details, cards, tags and uploaded files are deleted, along with the PostHog usage events, crash reports and session recordings linked to the account, within the privacy policy's 30 days.

#### Data safety

##### Overview

- **Collects or shares any of the required data types:** yes.
- **All collected data is encrypted in transit:** yes (HTTPS and WSS only).
- **Users can request that data be deleted:** yes, in the app and on the web.
- **Shared with third parties:** none. WorkOS, Cloudflare and PostHog are service providers acting for Teak, which Play doesn't count as sharing.

##### Data types collected

| Data type | Collected | Shared | Optional | Purposes |
| --- | --- | --- | --- | --- |
| Personal info: Name | Yes | No | No | Account management |
| Personal info: Email address | Yes | No | No | Account management, App functionality, Analytics |
| Personal info: User IDs | Yes | No | No | Account management, App functionality, Analytics |
| Photos and videos: Photos | Yes | No | Yes | App functionality |
| Photos and videos: Videos | Yes | No | Yes | App functionality |
| Audio: Voice or sound recordings | Yes | No | Yes | App functionality |
| Audio: Other audio files | Yes | No | Yes | App functionality |
| Files and docs | Yes | No | Yes | App functionality |
| App activity: Other user-generated content (notes, links, tags) | Yes | No | Yes | App functionality |
| App activity: App interactions | Yes | No | No | Analytics |
| App info and performance: Crash logs | Yes | No | No | Analytics (stability) |
| App info and performance: Diagnostics | Yes | No | No | Analytics (stability) |
| Device or other IDs | Yes | No | No | Analytics |

PostHog handles the analytics rows: app open and close events and crash reports, linked to the account ID (email as a person property) and a random pre-sign-in install ID. No advertising or hardware IDs.

##### Not collected

- Location
- Contacts
- Calendar
- Messages
- Health
- Financial info
- Web browsing history
- Search history (searches run on the server and aren't stored)
- Installed apps
- Advertising ID

##### Is data processed ephemerally?

No. Cards are stored until the person deletes them.

#### Permissions to declare

- **`RECORD_AUDIO`:** asked for only when recording a voice memo.
- **`CAMERA`:** asked for only when taking a photo from the Add screen.
- **`POST_NOTIFICATIONS`:** asked for once before the first upload, to show upload progress.
- **`FOREGROUND_SERVICE_DATA_SYNC`:** uploads a file the person chose, with a visible notification. In the Foreground service permissions form, the task is Network processing, "Other" (uploading or downloading), and the video is https://drive.google.com/file/d/1MYtPMeRMwYtlkYT1I_jqqHndZHfCRxPA/view (shared "anyone with the link" from hello@praveenjuge.com's Drive; it picks a file, allows notifications, and shows "Saving to Teak" in the background). Re-record it if the upload flow changes.

#### Store listing assets

`store.config.json` and `listing/en-US/graphics/` (`icon.png` 512 × 512, `feature_graphic.png` 1024 × 500, five 1080 × 1920 `phone-screenshots/`) are published by each release; images come from "Screenshots" below. Tablet screenshots (7-inch and 10-inch) are still to come.

## Browser extension

`.github/workflows/extension-release.yml` ships Chrome to the Chrome Web Store, Firefox to addons.mozilla.org (AMO), and both zips to the GitHub Release.

### Extension release

1. Do the shared preparation above and merge it to `main`. `Version Tag` creates `v<version>` and dispatches `Extension Release`.
2. Chrome job: builds the production zip, submits it, attaches `teak-extension-<version>-chrome.zip`. Firefox job: builds the zip and sources zip, runs `web-ext lint`, submits to AMO as listed with sources, attaches `teak-extension-<version>-firefox.zip` and `teak-extension-<version>-sources.zip`.
3. Done when the zips are on the GitHub Release and both stores accepted the submission. Review continues afterwards.

### Extension listing and privacy

Listing text for every language is in `apps/extension/store-listing/listing.md`; paste changes into the stores by hand. Never list site or brand names: Chrome rejects them as keyword spam.

Update disclosures in the release that changes what the extension sends:

- **Chrome, Privacy practices:** **Website content** (saved pages, text, files, and the saved page's rendered HTML, gzipped to `POST /v1/page-snapshots/upload` after password, hidden, one-time-code and payment-card fields are cleared) and **Web history** (signed in, the badge sends the active tab's address without `#fragment` to `GET /v1/cards/duplicate`). The `scripting` and host-access justification says it reads the page when you save. Changes here can lengthen review.
- **AMO:** `data_collection_permissions` in `apps/extension/wxt.config.ts` declares `websiteContent`, `browsingActivity` and `searchTerms`. Firefox sends no PostHog data, so no technical data.

### Extension recovery

- Rerun a job for transient failures; a job skips publishing when its zip is already on the Release, so one browser never resubmits the other.
- Anything needing a code or workflow fix ships as the next patch. Never move a tag or reupload a version number (AMO keeps every number it has seen).
- Frozen-lockfile failure: the version commit lacked the synced `bun.lock`; fix in the next patch.
- AMO lint error or rejection: fix what the message says, ship the next patch. If the job failed after AMO accepted the upload, rerun: "already exists" counts as done and assets reupload with `--clobber`.
- If AMO holds a version while Chrome ships, the next patch replaces it.

### Extension secrets

Chrome: `CHROME_EXTENSION_ID`, `CHROME_PUBLISHER_ID`, `CHROME_CLIENT_ID`, `CHROME_CLIENT_SECRET`, `CHROME_REFRESH_TOKEN` (generate with the Chrome Web Store upload tooling's current procedure). AMO: `AMO_JWT_ISSUER`, `AMO_JWT_SECRET` ("Manage API Keys" in the AMO Developer Hub, as the listing's owner; passed to `web-ext` as `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET`). Never print or commit them; if they leak or expire, revoke, recreate and update the secrets.

### AMO first listing (done once, by hand)

Each store's first upload is manual; automation (`web-ext sign --channel=listed --upload-source-code teak-extension-<version>-sources.zip --approval-timeout 0`) needs the item to exist.

1. Build from the tag as the workflow does, or download both Firefox zips from the Release:

   ```bash
   VITE_PUBLIC_API_URL=https://teakvault.com/api \
   bun run --cwd apps/extension zip:firefox
   ```

2. `bunx web-ext@8.10.0 lint --source-dir apps/extension/.output/firefox-mv3` must show no errors (two `innerHTML` warnings come from React DOM).
3. Submit a new listed add-on ("On this site") with the Firefox zip, then the sources zip.
4. Listing: name, summary, description, categories, support `https://teakvault.com/docs/support`, privacy `https://teakvault.com/docs/privacy-policy`, the Chrome popup screenshots, slug `teak` (`https://addons.mozilla.org/firefox/addon/teak/`; if different, update `extension.mdx`, `AppsGrid.astro` and the AMO probe).
5. Paste the notes below into "Notes to Reviewer" with a production test account's email and password, kept only there and in the password manager.
6. After approval, smoke-test sign-in, a page save and address-bar search in a clean Firefox profile.

#### AMO reviewer notes

> Teak is a monorepo. The sources zip holds the root manifests, `bun.lock`, the extension (`apps/extension`) and the workspace packages it imports (`packages/shared`, `packages/i18n`, `packages/sdk`).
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

After the shared preparation is merged, Version Tag dispatches `.github/workflows/npm-release.yml` on the tag. After a lockstep check of every manifest, three jobs run side by side: `sdk` builds `packages/sdk/dist`, packs it, installs that exact tarball in a project outside the monorepo (`scripts/repo/sdk-package.test.ts`) and publishes it; `cli` builds `teak-cli` (binary `teak`), checks `--version` and publishes; `mcp-registry` is below. Each skips a version that is already published, so a rerun on the same tag only retries what's missing. Never move a tag or overwrite a version. Check with `npm view teak-sdk@<version> version` and `npm view teak-cli@<version> version`.

Dispatch it with `-f dry_run=true` from any branch to run everything but the publishes.

Both packages publish through npm trusted publishing (OIDC) for `praveenjuge/teak`, workflow `npm-release.yml`, no environment; no npm token exists in GitHub. `npm trust list teak-sdk` shows the setting. To change the workflow file, Praveen runs, from a logged-in npm 11.15+ with 2FA, for each package: `npm trust list <pkg>`, `npm trust revoke <pkg> --id=<id>`, then `npm trust github <pkg> --file npm-release.yml --repo praveenjuge/teak --allow-publish --yes`. A new trust setting must publish within 2 days or it expires, so do it just before a release. A package that doesn't exist yet needs a first publish from a local npm login; see [npm trust](https://docs.npmjs.com/cli/v11/commands/npm-trust/).

### MCP Registry and Claude directory

`server.json` registers `com.teakvault/mcp` in the MCP Registry, verified by a DNS record on `teakvault.com`. The Claude plugin is under "Claude directory" below; the directory picks up new versions from `main`.

The `mcp-registry` job of `npm-release.yml` publishes each tag: it skips a version already listed, verifies `mcp-publisher` with cosign, logs in with `login dns --domain teakvault.com`, publishes and confirms `https://registry.modelcontextprotocol.io/v0/servers/com.teakvault%2Fmcp/versions/<version>`. The registry refuses repeats, so a missed version is skipped.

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

Teak has two paired listings in Claude's directory, managed by Praveen at
<https://claude.ai/directory/manage>: the MCP connector
(`https://teakvault.com/mcp`) and the plugin (`plugins/teak`, mirrored to
`praveenjuge/teak-plugin`). Listing text, categories and screenshots live in
the portal; change them there. Escalations: `mcp-review@anthropic.com`
(connector), `directory@anthropic.com` (plugin or listing ownership).

#### Updating the connector

Tool changes sync from the server. When tools, sign-in or the card view
change:

1. Keep what review checked: every tool has a `title` and
   `readOnlyHint`/`destructiveHint` (`packages/api/src/mcp/catalog.ts`),
   deletes need `confirm: true`, names stay under 64 characters, and the card
   view (`ui://teak/cards.html`, `apps/core-worker/mcp-app`) makes no network requests
   and allows images from `files.teakvault.com` only.
2. Check OAuth discovery still advertises Client ID Metadata Documents,
   `none` token auth, PKCE `S256` and a `registration_endpoint`:

   ```bash
   curl -s https://teakvault.com/.well-known/oauth-protected-resource/mcp
   curl -s "$(curl -s https://teakvault.com/.well-known/oauth-protected-resource/mcp | jq -r '.authorization_servers[0]')/.well-known/oauth-authorization-server" \
     | jq '{client_id_metadata_document_supported, token_endpoint_auth_methods_supported, code_challenge_methods_supported, registration_endpoint}'
   ```

3. Add `https://teakvault.com/mcp` as a custom connector in a Claude
   organization, sign in, and call each tool family (search, get, create,
   update, favorite, archive, tags, folders, highlights, delete to Trash,
   restore). The card view must render for search, get, list favorites and
   create. Repeat in Claude Code
   (`claude mcp add --transport http teak https://teakvault.com/mcp`) and the
   MCP Inspector.
4. If reviewers need to sign in again, reseed their production account with
   `TEAK_API_KEY=... bun run seed demo --apply`
   (safe to re-run; revoke the key afterwards). Its password stays in the
   password manager.

#### Updating the plugin

- Edit it only in `plugins/teak`; its `version` moves with every release
  ("Shared preparation" above).
- Check it with `claude plugin validate ./plugins/teak`;
  `scripts/repo/claude-plugin.test.ts` checks its tool names and server URL.
- `.github/workflows/claude-plugin-sync.yml` pushes
  `git subtree split --prefix plugins/teak` to the mirror on every `main`
  push that touches it (deploy key in the `TEAK_PLUGIN_DEPLOY_KEY` secret),
  and the directory picks it up through the mirror's push webhook. A hand
  push to the mirror breaks the next sync: reset the mirror to the split,
  don't force it from the workflow.

## ChatGPT and Codex

### Build and test

Run `bun run plugin:openai` from the repo root. Upload only `dist/openai/teak.zip`.
The build uses the Claude plugin's release version, author, links, icon, skill and server URL.
Edit listing copy, review cases and OAuth settings in `scripts/repo/openai-plugin.ts`.
The ZIP contains no reviewer credentials.

Run `bun test scripts/repo/openai-plugin.test.ts scripts/repo/claude-plugin.test.ts`.
Check the [local install](../skills/verify-teak/features/backend.md) and sign in to Teak
in a new Codex session. Keep the marketplace directory outside temporary checkouts for a
persistent install. In ChatGPT developer mode, connect `https://teakvault.com/mcp` with OAuth
for a prepublication test. Use a separate profile for review.

### Prepare the reviewer library

1. Sign up at <https://teakvault.com/app> with an empty dedicated inbox alias and a unique
   password. Verify the address. Store the password in a password manager. Test a fresh
   browser sign-in with only the email and password. If it needs an inbox code, SSO or MFA,
   resolve reviewer access before submitting. Keep personal account protections intact.
2. In that account, create a temporary key under Settings → Integrations → API keys.
   In zsh, use a hidden prompt in a subshell. Confirm the dry run shows an empty demo
   library and you are using the review account before typing yes.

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

3. Revoke the key even if seeding failed. Check that the last run reports no missing cards.
   Let previews finish. Verify the eight cases from the ZIP in fresh conversations.
   Supply the login only in the dashboard's private reviewer fields.

### Recording script

Use the demo library throughout. Hide credentials, account menus, other tabs and notifications.
Capture real responses and approvals. Pause for sign-in and resume on the connected screen.

| Time | Show | Say |
| --- | --- | --- |
| 0–15s | ChatGPT desktop, Teak connected. Ask “Find the cards tagged typography in Teak.” | “These are references I saved in Teak. I can open Helvetica or International Typographic Style straight from the results.” |
| 15–30s | Open one result in Teak, then return and ask “What did I write on my Dieter Rams link in Teak?” | “I can also retrieve my own notes. This one is a reminder for our redesign review.” |
| 30–45s | Ask “Save this note in Teak with the tag redesign: Compare the two navigation drafts on Friday.” Approve the save and show the new card. | “I can save a decision from this conversation and tag it for later.” |
| 45–60s | In Codex ask “Show my five most recent Teak cards.” Show the new note. | “When I switch to Codex, the same note is already in my library.” |
| 60–75s | ChatGPT mobile, ask “Which links have I starred in Teak?” Open a favorite. | “I can revisit my favorites on my phone too.” |
| 75–90s | Ask to delete just the Friday demo note. Show the confirmation and decline. | “Teak asks before moving this card to Trash. I can keep it by declining.” |

Test the recording link signed out. Avoid showing any private links outside the demo.
Remove only the recording's sample note after filming.

### Submit

1. Use the verified personal organization and an eligible project in the
   [Plugins dashboard](https://platform.openai.com/plugins). Check for an existing Teak
   submission before uploading. Select remote MCP, review the imported Productivity listing,
   five positive cases, three negative cases and release notes.
2. The owner completes domain verification at
   `https://teakvault.com/.well-known/openai-apps-challenge` using the portal's exact text.
   Connect the hosted server, complete OAuth, then scan the live tools after any pending
   server changes have shipped. Check all tool hints against the live behavior, including
   overwrites and deletes. Supply explanations if requested. Resolve skill scan findings.
3. Add the recording URL and private demo login. The owner reviews publication settings,
   availability and legal attestations. Submit for review and record the resulting status.
   Publishing after approval is a separate decision.

See [submission](https://developers.openai.com/plugins/deploy/submission),
[validation](https://developers.openai.com/plugins/deploy/submission-errors) and
[guidelines](https://developers.openai.com/plugins/app-guidelines).

## Screenshots

One tool makes every store image and every docs image from the same
showcase library and meadow wallpaper (`scripts/screenshots/wallpaper.jpg`). Run it as
`bun run screenshots <seed | store | docs | tour> …` from the repository root
(`scripts/screenshots/run.ts`); each step is also a plain script you can run with `bun`.

| Target | Makes | Folder |
| --- | --- | --- |
| `store` | App Store, Play, Raycast, Chrome Web Store and AMO images: a two-line headline over the wallpaper and a real capture of the app | `scripts/screenshots/store/` |
| `docs` | Every docs image (1600 × 1000 WebP, a window on the wallpaper holding a web app capture or an HTML mock) and the home page's showcase captures | `scripts/screenshots/docs/` |
| `tour` | The tour video every new account gets, its thumbnail and its hover strip, in `apps/core-worker/assets/onboarding/` | `scripts/screenshots/tour/` |

### Shared

- The showcase cards, with sources and licenses, and the extra cards the
  docs Features shots need, are a set in `scripts/seed/cards.ts`; their files
  are in `scripts/seed/files/`. `bun run screenshots seed` is
  `bun run seed showcase`: it saves the set into the account of
  `TEAK_API_KEY` (`TEAK_API_URL` picks the backend) through the SDK. It
  reports what's missing; `--apply` adds it; `--refresh` trashes and re-adds
  the set so it leads; `--docs` (with `--apply`) also adds a folder, linked
  notes, a table and a highlighted Wikipedia article. Previews and AI tags
  take a minute.
- `scripts/screenshots/lib.ts`: the repository paths, the browser (a scoped Effect resource) and `exec` for device tools; every step is an Effect program run with `runScript`. Both targets
  use `CHROME_PATH` if set, else Google Chrome on a Mac, else Playwright's
  Chromium.

### Tour target

`bun run screenshots tour record` films a new account's own library on the
local stack (`bun run dev --detach`), one frame at a time, and prints the
length. Put it in `duration` in
`apps/core-worker/src/backend/background/onboardingCards.ts`, and change the
card's notes and summary there if the story changed. The library in the film
shows the tour's own thumbnail, so after a change to the library's look run it
twice.

### Store target

| Store | Raw captures | Final images |
| --- | --- | --- |
| Apple app, iPhone (`apple-iphone`) | `apps/apple/store/source/iphone/` | `apps/apple/store/screenshots/iphone/en-US/` (1320 × 2868) |
| Apple app, iPad (`apple-ipad`) | `apps/apple/store/source/ipad/` | `apps/apple/store/screenshots/ipad/en-US/` (2064 × 2752) |
| Apple app, Mac (`apple-mac`) | `apps/apple/store/source/mac/` | `apps/apple/store/screenshots/mac/en-US/` (2880 × 1800) |
| Play Store | `apps/android/store/source/` | `apps/android/store/listing/en-US/graphics/phone-screenshots/` (1080 × 1920) and `feature_graphic.png` (1024 × 500) |
| Raycast Store (`raycast`) | `store/source/raycast/` | `apps/raycast/metadata/` (2000 × 1250) |
| Chrome Web Store and Firefox AMO (`extension`) | `store/source/extension/` | `apps/extension/store-listing/images/` (1280 × 800, plus the 440 × 280 and 1400 × 560 promo tiles) |

Raw captures are committed, so a headline change is a re-render.

- `scripts/screenshots/store/shots.ts`: every image in order with its headline, device and
  frame. Headlines must set in Allo in exactly two lines (`scripts/screenshots/store/render.ts`
  fails otherwise): one short sentence, no line break, `keep()` around
  phrases that mustn't split.
- `scripts/screenshots/store/capture.ts` (status bars, captures), `scripts/screenshots/store/render.ts` (frame,
  compose, validate), `scripts/screenshots/store/publish-apple.sh` (upload a set to App Store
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
   - Extension: sign the installed extension in, open `chrome-extension://<id>/popup.html` in a background tab of a window whose active tab is the page to save, make it active, and capture `body` at 2x as `NN-*-popup.png`; capture the page at 1280 × 800 (2x) as `NN-*-page.png`; the reader shot is the docs capture (`bun run screenshots docs capture reader` leaves `reader.png` in the docs folder's `.cache`). Context menus, address-bar suggestions and the badge can't be captured.
5. **Render.** `bun run screenshots store render [apple-iphone apple-ipad apple-mac android raycast extension]` (`asc screenshots frame` for iPhone and iPad, a Pixel frame for Android, `asc screenshots validate` on Apple sets). Look at every image.
6. **Publish, only after approval.**
   - Apple: each release uploads the committed sets ("App Store screenshots" above). By hand: `bun run screenshots store publish apple-<iphone|ipad|mac> <version-id>` with the editable version from `asc versions list --app 6756574989`.
   - Play: each Android release publishes changed images ("Android" above).
   - Raycast: ships with the next store release.
   - Extension: upload by hand to the Chrome Web Store (screenshots, promo tiles) and AMO (screenshots).

Tools: asc 5.14+, Koubou 0.20.0 (`pipx install koubou==0.20.0`, `kou setup-frames`), `axe` (`brew install cameroncooke/axe/axe`), Google Chrome, and for Android JDK 21 plus an Android 17 system image.

### Docs target

| Kind | What it shows | Made by |
| --- | --- | --- |
| `web`, `window` | The whole web app window | `scripts/screenshots/docs/capture.ts` |
| `web`, `focus` | One part of it, such as an open card or a menu, with numbered markers when the page explains them | `scripts/screenshots/docs/capture.ts` |
| `web`, `raw` | A bare capture for `apps/docs/public/home-showcase` | `scripts/screenshots/docs/capture.ts` |
| `mock` | A terminal, chat, editor, browser, email or diagram | `scripts/screenshots/docs/mocks.ts` |

- `scripts/screenshots/docs/shots.ts`: every image, its alt text (as the page uses it), and
  `PAGES_WITHOUT_IMAGES`.
- `scripts/screenshots/docs/capture.ts`: signs in to the local stack and captures web shots into
  a git-ignored cache. `scripts/screenshots/docs/mocks.ts`: HTML for every mock and diagram.
  `scripts/screenshots/docs/render.ts`: frames and writes WebP. Mocks use Allo
  (`apps/docs/public/fonts`) and JetBrains Mono.
- `scripts/screenshots/docs/shots.test.ts`: fails when a page lacks an image, an image is missing
  or stale, or alt text drifts from `scripts/screenshots/docs/shots.ts`.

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

To add an image, add a shot to `scripts/screenshots/docs/shots.ts`, its steps to `PREPARE` in
`scripts/screenshots/docs/capture.ts` (for a web shot) or its HTML to `scripts/screenshots/docs/mocks.ts`, render it,
and put it on the page with the shot's alt text:
`![<alt>](./images/<name>.webp)`, or `../images/` from a page in a group
folder.

Blog posts (`apps/docs/content/blog`) use the same pipeline: a blog shot sets
`out: BLOG_IMAGES` and a pastel gradient `backdrop`. Each post opens with a
cover named after its file and can show a docs image with
`../docs/images/<name>.webp`.
