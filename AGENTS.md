# Teak agent guide

Teak is a personal knowledge hub for collecting, remembering, and rediscovering ideas and inspiration.

## Start here

The public docs in `apps/docs/content/docs` are the only source for how Teak is built, run, tested and contributed to. Read them from this checkout, not teakvault.com. Sections marked `<Visibility for="agents">` are for you.

| Before you | Read |
| --- | --- |
| run the app, push backend code, or work in a worktree or cloud session | `apps/docs/content/docs/(open-source)/development.mdx` |
| change how apps, the backend and the Workers connect | `apps/docs/content/docs/(open-source)/architecture.mdx` |
| change a workspace | its section in `apps/docs/content/docs/(open-source)/workspaces.mdx` (the web app, `packages/shared` and Raycast also have their own `AGENTS.md`) |
| add, change or delete a test, or run the end-to-end suite | `apps/docs/content/docs/(open-source)/testing.mdx` |
| add a field, table, index, public API operation, backfill, workflow step, or a docs or changelog page | `apps/docs/content/docs/(open-source)/adding-a-feature.mdx` |
| change the docs site or a page in it (`apps/docs`) | "Docs" in `apps/docs/content/docs/(open-source)/adding-a-feature.mdx` |
| add or change text people read in the web app or extension | `apps/docs/content/docs/(open-source)/translating.mdx` |
| touch deployment config, Worker bindings or secrets | `apps/docs/content/docs/(open-source)/self-hosting.mdx` |
| open a pull request or post on GitHub | "Pull requests" in `apps/docs/content/docs/(open-source)/development.mdx` |

- Before your first change in a session, read "Rules every change keeps" in `architecture.mdx`.
- Use Bun; `package.json` has the pinned version and commands.
- Agent guides are `AGENTS.md` files only (Claude Code reads them when no `CLAUDE.md` exists). A workspace gets its own only for rules its `workspaces.mdx` section doesn't hold. Plain TypeScript several surfaces share lives in `packages/shared` (`@teak/shared`).
- Run the app with `bun run dev --detach`; `bun run dev --status` prints the URLs and sign-in, `bun run dev --stop` stops it. Never bind production credentials locally.
- New English text goes into all seven other catalogs in the same PR.

## Teak's own deployments

`.agents` holds what isn't for the public site: deployments, credentials, runbooks and records; `.agents/README.md` lists every file. Read `.agents/guides/analytics.md` before adding an event or touching telemetry, and `.agents/guides/environment.md` before touching a credential.

## Verification

Every change ends with proof:

- **Prove it works** (`.agents/skills/principle-prove-it-works/SKILL.md`): check the real artifact (run the feature, read the stored value, inspect the diff). A passing build or test run alone is not proof.
- **Verify in the running app.** For any change a user can observe (web, API, CLI, MCP, or the backend behind them), follow `.agents/skills/verify-teak/SKILL.md` and drive every touched feature through its `features/` recipes. Put the evidence in the PR's Proof section, and list in Verification what you drove and couldn't reach.
- **Map what you build.** A new or changed user-facing feature updates its file in `.agents/skills/verify-teak/features/` in the same PR and drives the new recipe once.
- When recipes drift from the app, audit the map with "Keeping the map honest" in `.agents/skills/verify-teak/SKILL.md`.
- Add or update deterministic tests of user-observable behavior. Run the narrowest checks first, then what the change warrants.
- End-to-end tests (web, API, CLI, MCP) live in `packages/tests` and run against a local stack with the WorkOS emulator (`testing.mdx`, "End-to-end suite"). Run them with `bunx e2e run`; the `e2e` MCP server in `.mcp.json` drives a real browser against the local app. Never run `e2e feedback`.
- Never bypass git hooks with `--no-verify`. Fix the failing check.

## Release pointers

To release everything, load the `teak-release` skill. Every release follows `.agents/runbooks/releases.md` exactly: the shared preparation, then the product's section (Apple, Android, Browser extension, or CLI, SDK and MCP Registry), also when you release only one app, the CLI or the SDK.

- Store screenshots (iPhone, iPad, Mac, Play): `scripts/screenshots/README.md`

Every shipped manifest moves in lockstep, to the next patch unless a new minor or major is asked for; internal workspaces carry no version (`releasedPackageFiles` in `scripts/release/release-version.ts`).
