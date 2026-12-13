# Teak

Use Bun. Read relevant pages from `apps/docs/content/docs/(open-source)/` in this checkout, including agent-only notes.

- Before editing, read "Rules every change keeps" in `architecture.mdx` and the relevant section of `workspaces.mdx`. Check local guides in `apps/web`, `apps/raycast` and `packages/shared`.
- For worktrees, local setup, backend pushes and PRs, see `development.mdx`. Never bind production credentials locally or bypass Git hooks.
- For fields, indexes, API operations, backfills, workflows and docs, see `adding-a-feature.mdx`. Get owner approval for migrations and backfills. For Workflow replay and stale writes, use `.agents/skills/teak-core-worker/SKILL.md`.
- For web or extension copy, see `translating.mdx`. For bindings, see `self-hosting.mdx`. Before changing credentials read `.agents/guides/environment.md`. For telemetry read `.agents/guides/analytics.md`.
- For tests, see `testing.mdx`. Never run `e2e feedback`. Check the result with `.agents/skills/principle-prove-it-works/SKILL.md`. For observable changes, update and drive the affected recipes under `.agents/skills/verify-teak/`. Report evidence in Proof and gaps in Verification.
- For any release, load `teak-release` and follow `.agents/runbooks/releases.md`. For store screenshots see `scripts/screenshots/README.md`. Other operations are in `.agents/README.md`.
