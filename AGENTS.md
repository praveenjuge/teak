# Teak agent guide

Teak is a personal knowledge hub for collecting, remembering, and rediscovering ideas and inspiration.

## Start here

The public docs in `apps/docs/content/docs` are the only source for how Teak is built, run, tested and contributed to. Read them from this checkout, not teakvault.com. Sections marked `<Visibility for="agents">` are for you.

| Before you | Read |
| --- | --- |
| run the app, push backend code, or work in a worktree or cloud session | `apps/docs/content/docs/(open-source)/development.mdx` |
| change a workspace, or how apps, the backend and the Workers connect | `apps/docs/content/docs/(open-source)/architecture.mdx` ("Working in each workspace" has each app's rules) |
| add, change or delete a test, or run the end-to-end suite | `apps/docs/content/docs/(open-source)/testing.mdx` |
| add a field, table, index, public API operation, backfill, workflow step, or a docs or changelog page | `apps/docs/content/docs/(open-source)/adding-a-feature.mdx` |
| add or change text people read in the web app or extension | `apps/docs/content/docs/(open-source)/translating.mdx` |
| touch deployment config, Worker bindings or secrets | `apps/docs/content/docs/(open-source)/self-hosting.mdx` |
| open a pull request or post on GitHub | "Pull requests" in `apps/docs/content/docs/(open-source)/development.mdx` |

- Before your first change in a session, read "Rules every change keeps" in `architecture.mdx`.
- Use Bun; `package.json` has the pinned version and commands.
- Read the nearest nested `AGENTS.md` before changing a workspace. Plain TypeScript several surfaces share, and the app API and workflow RPC contract, live in `packages/shared` (`@teak/shared`).
- Run the app with `bun run dev --detach`; `bun run dev --status` prints the URLs and sign-in, `bun run dev --stop` stops it. Never bind production credentials locally.
- New English text goes into all seven other catalogs in the same PR.

## Teak's own deployments

`.agents` holds what isn't for the public site: deployments, credentials, runbooks and records; `.agents/README.md` lists every file. Read `.agents/guides/analytics.md` before adding an event or touching telemetry, and `.agents/guides/environment.md` before touching a credential.

## Verification

Every change ends with proof:

- **Prove it works** (`.agents/skills/principle-prove-it-works/SKILL.md`): check the real artifact (run the feature, read the stored value, inspect the diff). A passing build or test run alone is not proof.
- **Verify in the running app.** For any change a user can observe (web, API, CLI, MCP, or the backend behind them), follow `.agents/skills/verify-teak/SKILL.md` and drive every touched feature through its `features/` recipes. Put the evidence in the PR's Proof section, and list in Verification what you drove and couldn't reach.
- **Map what you build.** A new or changed user-facing feature updates its file in `.agents/skills/verify-teak/features/` in the same PR and drives the new recipe once.
- Run `maintain-verification-skill` when recipes drift from the app. Teak's verification skills live in `.agents/skills/verify-<app>/`, never `.cursor/skills/`.
- Add or update deterministic tests of user-observable behavior. Run the narrowest checks first, then what the change warrants.
- End-to-end tests (web, API, CLI, MCP) live in `packages/tests` and run against a local stack with the WorkOS emulator (`testing.mdx`, "End-to-end suite"). Run them with `bunx e2e run`; the `e2e` MCP server in `.mcp.json` drives a real browser against the local app. Never run `e2e feedback`.
- Never bypass git hooks with `--no-verify`. Fix the failing check.

## Release pointers

To release everything, load the `teak-release` skill. Before any release, do the shared preparation in `.agents/runbooks/releases.md`, then follow the product runbook exactly:

- Apple (iPhone, iPad, Mac): `apps/apple/release.md`
- Android: `apps/android/release.md`
- Browser extension: `apps/extension/release.md`
- CLI and SDK: "CLI" and "Public SDK publication" in `.agents/runbooks/releases.md`
- Store screenshots (iPhone, iPad, Mac, Play): `scripts/store-assets/README.md`

Every shipped manifest moves in lockstep, to the next patch unless a new minor or major is asked for; internal workspaces carry no version (`releasedPackageFiles` in `scripts/release/release-version.ts`).

<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": false` in the root `turbo.json` or `turbo.jsonc` to opt out; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->
