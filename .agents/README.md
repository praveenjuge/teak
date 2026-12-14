# Teak operations

- [PostHog events and redaction](guides/analytics.md) · [credentials and Files storage](guides/environment.md)
- [Release order](skills/teak-release/SKILL.md) · [product runbook](runbooks/releases.md) · [store screenshots](../scripts/screenshots/README.md) · [Claude directory](runbooks/claude-directory.md) · [OpenAI directory](runbooks/openai-directory.md)
- [Worker deploys, WAF and R2](runbooks/core-worker.md) · [vault recovery](runbooks/vault-backups.md) · [scheduled checks](runbooks/self-driving.md)
- [Workflow retries and stale writes](skills/teak-core-worker/SKILL.md) · [proof of results](skills/principle-prove-it-works/SKILL.md) · [local verification](skills/verify-teak/SKILL.md) · [published Teak skill](skills/teak/SKILL.md)
- [Comment review](skills/no-comments/SKILL.md) uses [Comment Sicko](agents/comment-sicko.md) from [pstack](https://github.com/cursor/plugins/tree/main/pstack). Upstream skills in `skills-lock.json` install via `bun run setup`.

## Contributor references

Under `apps/docs/content/docs/(open-source)/`, use `architecture.mdx` for Vectorize re-embedding, `workspaces.mdx` for app boundaries and `self-hosting.mdx` for bindings. See [shared helpers](../packages/shared/AGENTS.md), [Raycast](../apps/raycast/AGENTS.md) and [TanStack routing](../apps/web/AGENTS.md) for loaders and [editor round trips](../apps/web/src/components/text-editor/README.md) before changing Markdown.
