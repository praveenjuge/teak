# Teak

Use Bun. Read the matching page under `apps/docs/content/docs/(open-source)/` only when needed.

- Worktree ports and seeded sign-in → `development.mdx`, `bun run dev --detach`, then `bun run dev --status`. Never bind production credentials locally.
- User-visible changes → `.agents/skills/verify-teak/SKILL.md`. Test selection and WorkOS emulator → `testing.mdx`. Never run `e2e feedback` (external upload).
- Worker steps, `guardOf(job)`, vault migrations → `.agents/skills/teak-core-worker/SKILL.md`. API parity → `adding-a-feature.mdx`.
- Web and extension copy → `translating.mdx` glossary. Apple and Android parity → `packages/shared/__tests__/fixtures`.
- Telemetry, credentials, release and recovery → `.agents/README.md`. Public PR redaction → “Pull requests” in `development.mdx`.
