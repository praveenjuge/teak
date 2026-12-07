# Teak Apple Release Process

`.github/workflows/apple-release.yml` ships iPhone, iPad and Mac builds to one App Store listing, "Teak: Save Inspirations". Merging a lockstep patch bump to `main` is the only manual step.

App Store Connect app: `6756574989`

Bundle IDs: `com.praveenjuge.teak`, `com.praveenjuge.teak.share-extension`, `com.praveenjuge.teak.safari-extension`, `com.praveenjuge.teak.widgets`

App Group: `group.com.praveenjuge.teak`

## Canonical release

1. Do the shared preparation in `../../.agents/runbooks/releases.md` (it moves `MARKETING_VERSION` and the Safari extension manifest too) and merge to `main`.
2. `Version Tag` creates `v<version>` and dispatches `platforms=ios`; the Mac follows once iOS is live.
3. Per platform (`IOS`, `MAC_OS`), the build leg on the `xcode-27` runner (`scripts/select-xcode.sh`):
   - checks tag, lockstep versions, Xcode, asc and credentials; an older version in review or rejected is cleared and promoted to the new one. Dry runs stop here.
   - reuses a `VALID` build the manifest proves, or allocates a build number above every iOS and macOS build (never below 90), cross-checked with `asc builds next-build-number`.
   - signs with the repository key's distribution certificates and App Store profiles for all four bundles (each must carry the App Group), archives scheme `Teak`, verifies bundle IDs, versions, production app API URL, PostHog token (app only), entitlements, profiles and signatures, and uploads dSYMs with `posthog-cli dsym upload`.
4. The submit leg checks the package digest, runs `asc builds upload --wait` (exactly one `VALID` build), creates the version (`AFTER_APPROVAL`), applies `store/store.config.json` and the screenshot sets with `scripts/apply-store-metadata.sh` (`store/screenshots/README.md`), fills the age-rating fields, validates, runs review doctor and submits. Submit legs run one at a time.
5. A proof pass waits for `WAITING_FOR_REVIEW` and writes `teak-apple-<ios|macos>-<version>-app-store.json` to the GitHub Release.

Release notes: `version.whatsNew` in `store/store.config.json` or the `release_notes` input. A platform's first version has no What's New.

## Releasing the Mac

Platforms share one app info, and while one has a version in review `asc validate` stops with "app infos match". So iOS ships first; `Apple Release Status` (every 15 minutes while the iOS release has no Mac run yet, hourly otherwise) starts the Mac release from `main` once that version is Ready for Distribution on iOS, once per version. A failed Mac run isn't retried; rerun it:

```bash
gh workflow run apple-release.yml --ref main -f version=<version> -f platforms=macos -f dry_run=false
```

If the Mac can't wait for iOS review, once its build is attached: `asc review submissions-create --app 6756574989 --platform MAC_OS`, `asc review items-add` with the version ID, then `asc review submissions-submit`.

## Dry run

```bash
version="$(node -p "require('./package.json').version")"
gh workflow run apple-release.yml --ref main -f "version=$version" -f platforms=ios -f dry_run=true
```

`platforms=macos` or `both` for the Mac. Builds and changes nothing.

## Recovery

- A failed leg opens or updates the `Apple release v<version>` issue with asc status, review doctor output and the rerun command. Rerun from the tag or a `main` that contains it:

  ```bash
  gh workflow run apple-release.yml --ref main -f version=<version> -f platforms=<ios|macos> -f dry_run=false
  ```

- Reruns reuse a build only when its manifest proves ID, number and digest; a version already in review or live stays read-only.
- Keep the concurrency group name `mobile-app-store-ios-<repository>`; it stops build-number allocation overlapping.
- `asc release stage --dry-run` and `asc publish appstore --dry-run` exits are only recorded; the explicit asc sequence is canonical.

## One-time setup

The workflow points here when one is missing.

- **PostHog:** `POSTHOG_PROJECT_TOKEN` (required, passed as `TEAK_POSTHOG_TOKEN`); `POSTHOG_CLI_API_KEY` and `POSTHOG_CLI_PROJECT_ID` for dSYMs (skipped with a warning without them).
- **Extension bundle IDs** (universal):

  ```bash
  asc bundle-ids create --identifier com.praveenjuge.teak.safari-extension --name "Teak Safari Extension" --platform UNIVERSAL
  asc bundle-ids create --identifier com.praveenjuge.teak.widgets --name "Teak Widgets" --platform UNIVERSAL
  ```

- **App Group:** in the developer portal (the API can't), enable App Groups on all four bundle IDs and assign `group.com.praveenjuge.teak`. Old profiles are replaced automatically.
- **Screenshots:** Apple needs an iPad 13" set before an iPad-capable build passes review.
