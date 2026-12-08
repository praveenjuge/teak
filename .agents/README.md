# .agents

Every file here, for what root `AGENTS.md` doesn't cover. Before adding one,
check a contributor or self-hoster wouldn't need it too; if so, it belongs in
the public docs.

## Guides

| File | Read it when you |
| --- | --- |
| `guides/analytics.md` | add an event or touch PostHog telemetry |
| `guides/environment.md` | add or debug a credential or Files storage on Teak's own deployments |

## Runbooks

| File | Read it when you |
| --- | --- |
| `runbooks/releases.md` | release any product (shared preparation, Apple, Android, extension, CLI, SDK, MCP Registry) |
| `runbooks/core-worker.md` | deploy the Core Worker, set its secrets, or change Teak's WAF, R2 or Email Routing settings |
| `runbooks/self-driving.md` | run the daily production check or the weekly guide audit |
| `runbooks/claude-directory.md` | update Teak's connector or plugin in Claude's directory |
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
  `features/`. Its doctor is `.agents/skills/verify-teak/scripts/doctor.ts`,
  not `scripts/setup/doctor.ts`.
- `teak-core-worker` (`apps/core-worker`): rules and proof steps for that
  workspace.
- `teak-release`: releasing every product from one prompt;
  `runbooks/releases.md` stays the source for each product.

Upstream, pinned to a commit in `skills-lock.json` and gitignored:
`scripts/setup/agent-skills.ts` installs them (`bun run setup`,
`.agents/setup` and the SessionStart hook run it), and
`scripts/repo/agent-skills.test.ts` keeps them out of git. To move one to
upstream's latest, run `npx skills@1.10.1 update <name> -p -y` and commit
`skills-lock.json`; add one with `npx skills@1.10.1 add <source> -s <name> -a codex -y`
and list it in `.gitignore`.

- Cloudflare (`cloudflare/skills`): `wrangler`, `workers-best-practices`,
  `durable-objects`, `cloudflare-email-service`. `.mcp.json` registers
  Cloudflare's docs MCP server (`cloudflare-docs`).
- WorkOS: `workos`. Tooling: `shadcn`, `ultracite`, `e2e`.

Committed copies of pstack's skills (`cursor/plugins`), edited for Teak, so
no installer touches them: `principle-prove-it-works`,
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
