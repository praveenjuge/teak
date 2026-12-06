# .agents

What agents need that isn't for the public site: Teak's own deployments,
credentials, runbooks and records, plus the skills agents load. Root
`AGENTS.md` says when to read each file.

How Teak is built, run, tested and contributed to is public, in
`apps/docs/content/docs/(open-source)/`. Agent-only notes there go inside
`<Visibility for="agents">`. Before adding a file here, check a contributor or
self-hoster wouldn't need it too.

## Guides

| File | Read it when you |
| --- | --- |
| `guides/analytics.md` | add an event or touch PostHog telemetry |
| `guides/environment.md` | add or debug a credential or Files storage on Teak's own deployments |

## Runbooks

| File | Read it when you |
| --- | --- |
| `runbooks/releases.md` | prepare any release, or release the CLI or SDK |
| `runbooks/self-driving.md` | run the daily production check or the weekly guide audit |
| `runbooks/claude-directory.md` | submit or update Teak's listing in Claude's directory (connector and plugin) |
| `runbooks/watching-convex.md` | read the daily Convex usage count, now that every account is on teak-api |
| `runbooks/vault-backups.md` | check the nightly vault backups, or restore an account's vault |

Every guide and runbook starts with `Last reviewed: YYYY-MM-DD`; update it
when you check the file against the code.
`scripts/repo/agent-guide-paths.test.ts` fails when the line is missing or a
path in a guide no longer exists.

Plans for unshipped work go in their pull request or issue, not here.

## Skills

`skills/` holds the skills agents load; `.claude/skills` links here.

Teak's own, edited here:

- `teak`: using Teak through its API, MCP, SDK and CLI. The docs build
  publishes it.
- `verify-teak`: proving a change in the running app, with a feature map in
  `features/`. Every user-facing change updates its map. Its doctor is
  `.agents/skills/verify-teak/scripts/doctor.ts`, not
  `scripts/setup/doctor.ts`.
- `teak-convex-backend` (`packages/convex`) and `teak-core-worker`
  (`apps/core-worker`): rules and proof steps for those workspaces.
- `teak-release`: releasing every product from one prompt; the runbooks stay
  the source for each product.
- `verify-workflow-dispatch`: the TLA+ model of the workflow dispatch outbox.

Vendored, pinned in `skills-lock.json` (`scripts/repo/skills-drift.test.ts`
checks them). Update them with `npx skills`, never by hand, then delete the
`evals/` and `agents/` folders the installer adds.

- Cloudflare (`cloudflare/skills`): `wrangler`, `workers-best-practices`,
  `durable-objects`, `cloudflare-email-service`
  (`npx skills add cloudflare/skills -s <name> -a codex -y`). `.mcp.json`
  registers Cloudflare's docs MCP server (`cloudflare-docs`).
- Convex: `convex` and `convex-*`. WorkOS: `workos`. Tooling: `shadcn`,
  `ultracite`, `e2e`.
- From pstack (`cursor/plugins`): `principle-prove-it-works`,
  `create-verification-skill`, `maintain-verification-skill` and
  `no-comments`. They are written for Cursor; read the
  [Claude Code adapter](https://github.com/cursor/plugins/blob/main/pstack/docs/harness/claude-code.md)
  instead of the one their first line names. A verification skill lives in
  `.agents/skills/`, not `.cursor/skills/`. `/no-comments` runs the
  `comment-sicko` agent over the current diff.

## Agents

`agents/` holds subagent definitions; `.claude/agents` links here.
`comment-sicko` is copied verbatim from pstack
(`harness/pstack/claude-code/agents/comment-sicko.md`); `npx skills` doesn't
install agents, so update it by copying that file.

## Other files

- `setup`: prepares a fresh Linux VM (`development.mdx`, "Cloud agents").
- `resume`: restores the toolchain PATH when Amp resumes a VM.
- `hooks/session-start.sh`: the Claude Code SessionStart hook; it runs
  `hooks/start-docker.sh` in cloud sessions.
- `hooks/format-edited.ts`: the PostToolUse hook that formats edited files.
- `.state/`: ignored runtime state for the running stack.
