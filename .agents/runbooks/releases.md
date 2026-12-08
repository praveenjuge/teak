# Releases

Last reviewed: 2026-12-08

One runbook for every product. Each release starts with the shared preparation; merging it to `main` lets `Version Tag` run every product's workflow. Workflows that stop on a missing secret or setup step point to the matching section here. The `teak-release` skill gives the order and lessons for releasing everything at once.

## Shared preparation

Every release starts from one version change, from the repository root. It must be the next patch, or a new minor or major starting at 0 (`assertNextRelease` in `scripts/release/release-version.ts`); Version Tag and SDK Release check the same rule:

```bash
bun run release:prepare <version>
```

It updates every versioned file (listed once in `scripts/release/release-version.ts`: `releaseManifestFiles`, the `package.json` of each workspace that ships or labels a deployed build (`releasedPackageFiles`) plus the Safari, MCP Registry and Claude plugin manifests, and `appleVersionSources`), syncs `bun.lock` and `apps/raycast/package-lock.json`, then runs a frozen install and the lockstep validator. Commit the version-only diff as one change. After a partial failure, rerun with `--resume`.

Manual fallback:

1. Set `version` in every `releaseManifestFiles` file, and `MARKETING_VERSION` in every `appleVersionSources` file. Leave `CURRENT_PROJECT_VERSION`; the Apple workflow sets it.
2. `bun install` at the root; in `apps/raycast`, `npm install --package-lock-only --ignore-scripts --workspaces=false`.
3. At the root, `bun install --frozen-lockfile` and `node scripts/release/release-version.ts lockstep <version>` must pass without changing files. The validator also fails if an internal workspace (one not in `releasedPackageFiles`) has a `version`: internal workspaces carry none.
4. Commit every manifest, Apple version source and both lockfiles together.

Once merged, `Version Tag` creates the tag and its GitHub Release (`node scripts/release/github-release.ts create`), then dispatches each product's release workflow on the tag without waiting for it (rerunning Version Tag skips a product whose run is green or still going); never create or move tags by hand. Product workflows wait up to 10 minutes for the Release (`github-release.ts wait`); one dispatched for an older tag without a Release fails with the command to create it. Release waits share `pollUntil` in `scripts/release/release-cli.ts`.

Scripts workflows run with plain `node` before Bun is installed (`release-version.ts`, `apple-*`, `sdk-release`, `github-release`) must stay dependency-free, erasable-syntax TypeScript with `.ts` imports; jobs set up the pinned Node first. Other `scripts/` run with Bun.

## Apple (iPhone, iPad, Mac)

`.github/workflows/apple-release.yml` ships iPhone, iPad and Mac builds to one App Store listing, "Teak: Save Inspirations". Merging a lockstep patch bump to `main` is the only manual step.

App Store Connect app: `6756574989`

Bundle IDs: `com.praveenjuge.teak`, `com.praveenjuge.teak.share-extension`, `com.praveenjuge.teak.safari-extension`, `com.praveenjuge.teak.widgets`

App Group: `group.com.praveenjuge.teak`

### Apple release

1. Do the shared preparation above (it moves `MARKETING_VERSION` and the Safari extension manifest too) and merge to `main`.
2. `Version Tag` creates `v<version>` and dispatches `platforms=ios`; the Mac follows once iOS is live.
3. Per platform (`IOS`, `MAC_OS`), the build leg on the `xcode-27` runner (`apps/apple/scripts/select-xcode.sh`):
   - checks tag, lockstep versions, Xcode, asc and credentials; an older version in review or rejected is cleared and promoted to the new one. Dry runs stop here.
   - reuses a `VALID` build the manifest proves, or allocates a build number above every iOS and macOS build (never below 90), cross-checked with `asc builds next-build-number`.
   - signs with the repository key's distribution certificates and App Store profiles for all four bundles (each must carry the App Group), archives scheme `Teak`, verifies bundle IDs, versions, production app API URL, PostHog token (app only), entitlements, profiles and signatures, and uploads dSYMs with `posthog-cli dsym upload`.
4. The submit leg checks the package digest, runs `asc builds upload --wait` (exactly one `VALID` build), creates the version (`AFTER_APPROVAL`), applies `apps/apple/store/store.config.json` and the screenshot sets with `apps/apple/scripts/apply-store-metadata.sh` (`apps/apple/store/screenshots/README.md`), fills the age-rating fields, validates, runs review doctor and submits. Submit legs run one at a time.
5. A proof pass waits for `WAITING_FOR_REVIEW` and writes `teak-apple-<ios|macos>-<version>-app-store.json` to the GitHub Release.

Release notes: `version.whatsNew` in `apps/apple/store/store.config.json` or the `release_notes` input. A platform's first version has no What's New.

### Releasing the Mac

Platforms share one app info, and while one has a version in review `asc validate` stops with "app infos match". So iOS ships first; `Apple Release Status` (started by App Store Connect's webhook on each version state change, and hourly) starts the Mac release from `main` once that version is Ready for Distribution on iOS, once per version. A failed Mac run isn't retried; rerun it:

```bash
gh workflow run apple-release.yml --ref main -f version=<version> -f platforms=macos -f dry_run=false
```

If the Mac can't wait for iOS review, once its build is attached: `asc review submissions-create --app 6756574989 --platform MAC_OS`, `asc review items-add` with the version ID, then `asc review submissions-submit`.

### App Store Connect webhook

The Apple app's webhook posts version state changes to `https://teakvault.com/api/app-store-connect/events`. The Core Worker checks Apple's `x-apple-signature` with `APP_STORE_CONNECT_WEBHOOK_SECRET` and starts `Apple Release Status` on `main` (`source=app-store-connect`) with `GITHUB_RELEASE_DISPATCH_TOKEN`, a fine-grained token with Actions: write on this repository only. Without either secret the route answers 404 and only the hourly run remains.

To set it up or rotate it, put both secrets on the Core Worker (`.agents/guides/environment.md`), then create or update the webhook with the same secret and event `APP_STORE_VERSION_APP_VERSION_STATE_UPDATED`, in App Store Connect (Users and Access, Integrations, Webhooks) or the API's `POST /v1/webhooks`. Send a test ping there and check its delivery answered 200.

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
- `asc release stage --dry-run` and `asc publish appstore --dry-run` exits are only recorded; the explicit asc sequence is canonical.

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

## Android

Merging the lockstep version change to `main` is the only release step. `Version Tag` creates `v<version>`, and `.github/workflows/android-release.yml` submits the signed bundle to Google Play's internal track and production at full rollout; production goes live when Google approves.

App ID `com.praveenjuge.teak`. Version code is `major × 1,000,000 + minor × 1,000 + patch` (1.0.93 → 1000093).

### Android release

1. Do the shared preparation above, with release notes in `whatsNew` of `apps/android/store/store.config.json` (500 characters max). Empty sends "Small fixes and polish to keep saving and organizing your ideas smooth and reliable."; whatever it holds goes out every release until changed.
2. Merge. **`build`** runs lint, unit tests and the signed bundle, uploads the R8 mapping to PostHog, checks the upload certificate, version code and that PostHog holds the mapping for the bundle's map ID, and attaches `teak-android-<version>.aab` and the mapping to the GitHub Release (once per tag; reruns reuse it). **`publish`** takes that exact bundle and, in one Play edit, uploads it and the mapping, syncs listing text and images, points both tracks at the version code with the notes, validates and commits. `teak-android-<version>-play.json` on the Release proves both tracks serve it.
3. A failed run opens an `Android release v<version>` issue with Play's error and the rerun command; a later green run closes it.

Only the newest version ships: committing cancels any review in progress (`changesInReviewBehavior=CANCEL_IN_REVIEW_AND_SUBMIT`). Rerunning an older tag does nothing when production serves that code or higher.

**Listing:** `apps/android/store/store.config.json` is the `en-US` listing (title 30 characters, short description 80, full 4,000, `whatsNew`); images live in `apps/android/store/listing/en-US/graphics/` (from `scripts/store-assets`). Image sets are replaced only when their files change. The next release overwrites hand edits in Play Console.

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

## Browser extension

`.github/workflows/extension-release.yml` ships Chrome to the Chrome Web Store, Firefox to addons.mozilla.org (AMO), and both zips to the GitHub Release.

### Extension release

1. Do the shared preparation above and merge it to `main`. `Version Tag` creates `v<version>` and dispatches `Extension Release`.
2. Chrome job: builds the production zip, submits it, attaches `teak-extension-<version>-chrome.zip`. Firefox job: builds the zip and sources zip, runs `web-ext lint`, submits to AMO as listed with sources, attaches `teak-extension-<version>-firefox.zip` and `teak-extension-<version>-sources.zip`.
3. Done when the zips are on the GitHub Release and both stores accepted the submission. Review continues afterwards.

### Extension listing and privacy

Listing text lives in `apps/extension/store-listing/<locale>.md` (English plus seven languages, named like `_locales`: `pt_BR`, `zh_CN`). Stores don't read it from the upload: paste changed languages into the Chrome dashboard (**Store listing**) and AMO (**Edit Product Page**). Chrome takes only the description; the summary comes from `apps/extension/public/_locales/<locale>/messages.json`. Never list site or brand names: Chrome rejects them as keyword spam.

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

2. `npx web-ext@8 lint --source-dir apps/extension/.output/firefox-mv3` must show no errors (two `innerHTML` warnings come from React DOM).
3. Submit a new listed add-on ("On this site") with the Firefox zip, then the sources zip.
4. Listing: name, summary, description, categories, support `https://teakvault.com/docs/support`, privacy `https://teakvault.com/docs/privacy-policy`, the Chrome popup screenshots, slug `teak` (`https://addons.mozilla.org/firefox/addon/teak/`; if different, update `extension.mdx`, `AppsGrid.astro` and the AMO probe).
5. Paste the notes below into "Notes to Reviewer" with a production test account's email and password, kept only there and in the password manager.
6. After approval, smoke-test sign-in, a page save and address-bar search in a clean Firefox profile.

#### AMO reviewer notes

> Teak is a monorepo. The sources zip holds the root manifests, `bun.lock`, the extension (`apps/extension`) and the workspace packages it imports (`packages/shared`, `packages/files-protocol`, `packages/i18n`, `packages/sdk`).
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

### CLI

`teak-cli` (binary `teak`). After the shared preparation is merged, `.github/workflows/version-tag.yml` dispatches `.github/workflows/cli-release.yml`, which tests, builds and publishes with provenance. Check the run, then `npm view teak-cli@<version> version`.

### Public SDK publication

`SDK Release` publishes `teak-sdk` from the lockstep tag only (no branches, mismatched tags or commits outside `main`). It tests the packed tarball (from `packages/sdk/dist`, built by `bun run --cwd packages/sdk build`) in a separate consumer, then publishes that exact tarball with provenance. Only a registry 404 for the version allows publishing.

It uses npm trusted publishing (OIDC) for `praveenjuge/teak`, workflow `sdk-release.yml`, environment `npm-sdk-release` (version tags only, no required reviewers); no npm token exists in GitHub. Re-establishing trust needs the package to exist: with explicit approval, stage the reviewed tarball from the isolated local npm login (npm makes a `0.0.0-stage` placeholder; don't approve it). Account setup needs separate approval. See [npm trust](https://docs.npmjs.com/cli/v11/commands/npm-trust/) and [staged publishing](https://docs.npmjs.com/staged-publishing/).

To retry, dispatch `SDK Release` on the same tag; a published version passes only if its bytes match. Investigate conflicts or failed verification; never move the tag or overwrite a version.

### MCP Registry and Claude directory

`server.json` registers `com.teakvault/mcp` in the MCP Registry, verified by a DNS record on `teakvault.com`. The Claude plugin (`plugins/teak`) is in `.agents/runbooks/claude-directory.md`; the directory picks up new versions from `main`.

`.github/workflows/mcp-registry-release.yml` publishes each tag: it checks `server.json`'s version, skips a version already listed, verifies `mcp-publisher` with cosign, logs in with `login dns --domain teakvault.com`, publishes and confirms `https://registry.modelcontextprotocol.io/v0/servers/com.teakvault%2Fmcp/versions/<version>`. The registry refuses repeats, so a missed version is skipped.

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
