# App Store screenshots

One folder per set, holding only the final PNGs in numbered order (`01-library.png`, …). `asc screenshots validate` rejects any other file, `.gitkeep` and READMEs included.

| Set | Folder | Display type | Size | Capture on |
| --- | --- | --- | --- | --- |
| iPhone 6.9" | `iphone/en-US/` | `APP_IPHONE_67` | 1320 × 2868 | iPhone 17 Pro Max simulator |
| iPad 13" | `ipad/en-US/` | `APP_IPAD_PRO_3GEN_129` | 2064 × 2752 | iPad Pro 13-inch simulator |
| Mac | `mac/en-US/` | `APP_DESKTOP` | 2880 × 1800 | Teak window on a Retina Mac |

## Capture

`scripts/screenshots/README.md` runs the whole pipeline. Underneath, with a Release build signed in to the showcase account:

- iPhone and iPad: `asc screenshots capture --bundle-id com.praveenjuge.teak --name 01-library --output-dir <folder>` (`--udid` if several simulators are booted).
- Mac: `asc screenshots capture --provider macos --bundle-id com.praveenjuge.teak --name 01-library --output-dir <folder>`, window at 1440 × 900 points.
- Validate: `asc screenshots validate --path apps/apple/store/screenshots/ipad/en-US --device-type APP_IPAD_PRO_3GEN_129`.

List the file names in order under `screenshots.<iphone|ipad|mac>` in `../store.config.json`; the release refuses a folder that doesn't match exactly.

## Publishing

`apps/apple/scripts/apply-store-metadata.sh` (run by `.github/workflows/apple-release.yml`) replaces each set with `scripts/screenshots/store/publish-apple.sh` and waits until App Store Connect holds the exact files. iOS releases publish iPhone and iPad; Mac releases the Mac set. Empty sets are skipped, but Apple needs an iPad set before the first iPad-capable build and a Mac set before the first Mac submission.
