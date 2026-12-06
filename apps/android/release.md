# Teak Android release process

Merging the lockstep version change to `main` is the only release step. `Version Tag` creates `v<version>`, and `.github/workflows/android-release.yml` submits the signed bundle to Google Play's internal track and production at full rollout; production goes live when Google approves.

App ID `com.praveenjuge.teak`. Version code is `major × 1,000,000 + minor × 1,000 + patch` (1.0.93 → 1000093).

## Each release

1. Do the shared preparation in `../../.agents/runbooks/releases.md`, with release notes in `whatsNew` of `apps/android/store/store.config.json` (500 characters max). Empty sends "Small fixes and polish to keep saving and organizing your ideas smooth and reliable."; whatever it holds goes out every release until changed.
2. Merge. **`build`** runs lint, unit tests and the signed bundle, uploads the R8 mapping to PostHog, checks the upload certificate, version code and that PostHog holds the mapping for the bundle's map ID, and attaches `teak-android-<version>.aab` and the mapping to the GitHub Release (once per tag; reruns reuse it). **`publish`** takes that exact bundle and, in one Play edit, uploads it and the mapping, syncs listing text and images, points both tracks at the version code with the notes, validates and commits. `teak-android-<version>-play.json` on the Release proves both tracks serve it.
3. A failed run opens an `Android release v<version>` issue with Play's error and the rerun command; a later green run closes it.

Only the newest version ships: committing cancels any review in progress (`changesInReviewBehavior=CANCEL_IN_REVIEW_AND_SUBMIT`). Rerunning an older tag does nothing when production serves that code or higher.

**Listing:** `store.config.json` is the `en-US` listing (title 30 characters, short description 80, full 4,000, `whatsNew`); images live in `listing/en-US/graphics/` (from `scripts/store-assets`). Image sets are replaced only when their files change. The next release overwrites hand edits in Play Console.

**Dry run** (whole edit, then discarded; any branch, any version; summary diffs against Play):

```bash
gh workflow run android-release.yml --ref <branch> -f version=<version> -f dry_run=true
```

**Rerun** an existing tag from `main` (must contain the tag); if production already serves it, only the proof is retried. Add `-f release_notes="…"` to override `whatsNew`:

```bash
gh workflow run android-release.yml --ref main -f version=<version> -f dry_run=false
```

## One-time setup

A run missing one of these fails and points here.

1. **Play Console:** verified personal developer account with production access; app "Teak: Save Inspirations" with trader status declared and Terms of Service https://teakvault.com/docs/terms-of-service; managed publishing off.
2. **Upload key:** `~/.teak-android/teak-upload.jks`, alias `upload`, password in the login Keychain as `teak-android-upload-key`, both in the password manager (losing it means a Google upload-key reset). SHA-256 `5C:3E:DD:C4:BE:80:5D:6F:F6:CC:7E:38:A2:92:6A:AD:9E:55:86:10:A3:5E:18:ED:F6:A3:B8:47:93:1D:1C:11`. The gitignored `apps/android/keystore.properties` points local builds at it (`storeFile=/Users/<you>/.teak-android/teak-upload.jks`, `keyAlias=upload`).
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

## If something goes wrong

- **"The caller does not have permission"** / 403: a missing permission above, or the invitation isn't accepted.
- **`invalid_grant`:** the `PLAY_SERVICE_ACCOUNT_JSON` key was deleted or rotated; make a new one.
- **Can't be sent for review:** an App content declaration is stale (Data safety, trader status, target audience). Fix it, rerun.
- **"Version code … has already been used"** or **Google rejects the update:** fix what's named and ship the next patch.
- **"PostHog has no uploaded R8 mapping …":** check `POSTHOG_CLI_API_KEY` still has error-tracking write on `POSTHOG_CLI_PROJECT_ID`, then rerun the failed jobs.
- **"The bundle is signed with …, not the upload key":** check `ANDROID_UPLOAD_KEYSTORE_BASE64` and its password.
