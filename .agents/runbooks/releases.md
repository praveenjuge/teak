# Shared release preparation

Last reviewed: 2026-12-06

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

Once merged, `Version Tag` creates the tag and its GitHub Release (`node scripts/release/github-release.ts create`); never create or move tags by hand. Product workflows wait up to 10 minutes for the Release (`github-release.ts wait`); one dispatched for an older tag without a Release fails with the command to create it. Release waits share `pollUntil` in `scripts/release/release-cli.ts`.

Scripts workflows run with plain `node` before Bun is installed (`release-version.ts`, `apple-*`, `sdk-release`, `watch-release-run`, `github-release`) must stay dependency-free, erasable-syntax TypeScript with `.ts` imports; jobs set up the pinned Node first. Other `scripts/` run with Bun.

## CLI

`teak-cli` (binary `teak`). After the shared preparation is merged, `.github/workflows/version-tag.yml` dispatches `.github/workflows/cli-release.yml`, which tests, builds and publishes with provenance. Check the run, then `npm view teak-cli@<version> version`.

## Public SDK publication

`SDK Release` publishes `teak-sdk` from the lockstep tag only (no branches, mismatched tags or commits outside `main`). It tests the packed tarball (from `packages/sdk/dist`, built by `bun run --cwd packages/sdk build`) in a separate consumer, then publishes that exact tarball with provenance. Only a registry 404 for the version allows publishing.

It uses npm trusted publishing (OIDC) for `praveenjuge/teak`, workflow `sdk-release.yml`, environment `npm-sdk-release` (version tags only, no required reviewers); no npm token exists in GitHub. Re-establishing trust needs the package to exist: with explicit approval, stage the reviewed tarball from the isolated local npm login (npm makes a `0.0.0-stage` placeholder; don't approve it). Account setup needs separate approval. See [npm trust](https://docs.npmjs.com/cli/v11/commands/npm-trust/) and [staged publishing](https://docs.npmjs.com/staged-publishing/).

To retry, dispatch `SDK Release` on the same tag; a published version passes only if its bytes match. Investigate conflicts or failed verification; never move the tag or overwrite a version.

## MCP Registry and Claude directory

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
