# Teak

Use Bun. Read relevant pages from `apps/docs/content/docs/(open-source)/` in this checkout, including agent-only notes.

- Before editing, read "Rules every change keeps" in `architecture.mdx` and the relevant section of `workspaces.mdx`. For Raycast also read `apps/raycast/AGENTS.md`. For the backend read `apps/core-worker/AGENTS.md` first, and run `bun run check:backend` as you work.
- For worktrees, local setup, backend pushes and PRs, see `development.mdx`. Never bind production credentials locally or bypass Git hooks.
- For fields, indexes, API operations, backfills, workflows and docs, see `adding-a-feature.mdx`. Get owner approval for migrations and backfills. For Workflow replay and stale writes, use `.agents/skills/teak-core-worker/SKILL.md`.
- For web or extension copy, see `translating.mdx`. For bindings, see `self-hosting.mdx`.
- For tests, see `testing.mdx`. Never run `e2e feedback`. Prove the result on the real thing with `.agents/skills/verify-teak/SKILL.md`, and update the recipes it drives for observable changes. Report evidence in Proof and gaps in Verification.
- For any release or store screenshots, load `teak-release` and follow `.agents/runbooks/releases.md`.
- Before changing credentials, deploys, WAF, R2 or vault backups, read `.agents/runbooks/operations.md`. For telemetry and the daily self-driving run, read `.agents/runbooks/analytics.md`.
- `.agents/skills/teak/SKILL.md` is the published Teak skill. Upstream skills pinned in `skills-lock.json` install with `bun run setup`.
