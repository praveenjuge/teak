---
name: teak-release
description: 'Release every Teak product from one prompt: the version change, the App Store, the browser extension, the CLI, SDK and MCP Registry, Android to Google Play, and the Raycast Store PR, then a status table. Use when asked to release, ship a new version, or "release everything", or to check how a release is going.'
---

# Release Teak

Merging one version change lets `Version Tag` run the Apple, extension, Android and npm (SDK, CLI and MCP Registry) workflows; the Raycast Store PR is done by hand. `.agents/runbooks/releases.md` stays the source for each product; this skill gives the order and lessons.

Work in a fresh branch from `origin/main`. Never `--auto` merge (`main` has no required checks, so it merges at once); wait for green, then `gh pr merge <n> --squash`.

## 1. See what's changing

- `git describe --tags --abbrev=0 origin/main`, then `git log --oneline v<last>..origin/main -- apps/<apple|android|extension|raycast|cli> packages/sdk`.
- Raycast: only the diff against the store's copy (`extensions/teak-raycast` on `raycast/extensions` main, via `gh api`) is unreleased; the top changelog entry may already have shipped under `{PR_MERGE_DATE}`.

## 2. The release PR

1. Run `bun run release:prepare <version>`. Default to a patch unless asked for a minor or major release.
2. Write real notes from user-visible changes in `version.whatsNew` (`apps/apple/store/store.config.json`) and `whatsNew` (`apps/android/store/store.config.json`, 500 characters). Never leave Android's empty.
3. In `apps/raycast/CHANGELOG.md`, add `## [<title>] - {PR_MERGE_DATE}` for what the store lacks, and give the previous entry its real merge date from the store's copy.
4. Prove Raycast outside the monorepo (if it needs a `teak-sdk` newer than its pin, this waits for section 4's pin bump): copy `apps/raycast` without its `bunfig.toml` (it preloads a monorepo file) to the scratchpad, then `npm ci`, `npx --no-install tsc --noEmit`, `bun test src/__tests__ --isolate`, `npx --no-install ray build -e dist`, `npx --no-install ray lint` (`--no-install` pins the lockfile's versions).
5. Commit, open the PR with the template, merge on green.

## 3. The tag workflows

`gh run list --commit <merge sha>`: Version Tag starts each product's workflow on the tag and finishes; its summary links each run. Follow those runs, not Version Tag. Check that the tag exists; if not, `gh workflow run version-tag.yml --ref main`. `Build iOS` cancelled after 15 minutes means GitHub had no Mac free: rerun its failed jobs.

- **npm (SDK, CLI, MCP Registry):** each job skips what's already published, so `gh run rerun <id> --failed` retries only what's missing. A 404 or ENEEDAUTH on publish means npm trust no longer names `npm-release.yml` (runbook, "CLI and SDK").
- **Apple:** iOS waits for review; the Mac starts once App Store Connect's webhook reports iOS Ready for Distribution (within a day if a webhook is missed).
- **Extension:** green means both stores accepted the upload.
- **Android:** green means Play is reviewing; a failure opens an issue with the rerun command.

## 4. Raycast Store PR

Read "Raycast extension" in `apps/docs/content/docs/(open-source)/workspaces.mdx`.

- Once npm has the new `teak-sdk`, set `teak-sdk` in `apps/raycast/package.json` to it, regenerate `apps/raycast/package-lock.json` (`npm install --package-lock-only --ignore-scripts --workspaces=false`), run section 2's step 4 checks outside the monorepo, and push that to `main` before `ray publish`: Raycast imports `teak-sdk/effect` and `teak-sdk/schema`, which only the new release publishes.
- `ray publish` refuses `-I` and stalls under a script's pseudo-terminal: run `npx --no-install ray publish` from `apps/raycast` in a Terminal-panel tab. It takes about 15 minutes.
- "getting fork" 422 about the `workflow` scope: `gh repo sync praveenjuge/raycast-extensions --branch main`, then retry.
- "some contributions are available": run `npx --no-install ray pull-contributions` (not `@raycast/api@latest`), keep ours for code and the changelog and theirs for the PNGs, restore anything outside `apps/raycast` to `HEAD`, commit, publish again, and land the screenshots on `main` in a PR. If its commit fails in the pre-commit hook (an old Bun pin), the pull is still recorded: when the store has nothing `main` lacks, just publish again.
- Retitle the draft PR `Update Teak: <changelog title>`, fill Description, Screencast and Checklist (with step 2's validation), then `gh pr ready <n> --repo raycast/extensions`.
- Fix review-bot comments in `apps/raycast` on a Teak PR first, `ray publish` again, then reply and resolve each thread.

## 5. Status table

Report one table (product, where, status, next step):

- iOS and Mac: `asc status --app 6756574989`.
- Chrome: `https://chromewebstore.google.com/detail/negnmfifahnnagnbnfppmlgfajngdpob`.
- Firefox: `curl -s https://addons.mozilla.org/api/v5/addons/addon/teak/`.
- CLI and SDK: `npm view teak-cli version`, `npm view teak-sdk version`.
- MCP Registry: `https://registry.modelcontextprotocol.io/v0/servers/com.teakvault%2Fmcp/versions/<version>` returns 200.
- Android: `https://play.google.com/store/apps/details?id=com.praveenjuge.teak`, plus Play Console's Publishing overview (read-only `aside exec`) for review state.
- Raycast: `gh pr view <n> --repo raycast/extensions`.

## Gotchas

- `cp` prompts before overwriting and hangs; use `/bin/cp -f`. Use `trash`, not `rm`. Under `pipefail`, `… | grep -q` can fail on SIGPIPE; capture into a variable first.
- Never launch the Mac app or take desktop screenshots unasked; drive Raycast's UI only when asked.
- "Release" includes the outward steps: store submissions and the Raycast PR.
