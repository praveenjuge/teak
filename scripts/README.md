# scripts

Repository scripts, each test beside the script it covers. It is the
`@teak/scripts` workspace, so Turbo runs its `typecheck`, `lint` and `test`
with the rest; its tests also cover `apps/apple/tests` and
`apps/android/tests`. The checks in `repo/` read the whole tree, so the `test`
task's inputs (`turbo.json`) are every file outside build output. Other
workspaces import these modules as `@teak/scripts/<path>`.

| Folder | What's there |
| --- | --- |
| `dev/` | `bun run dev` and the stack it runs: ports per worktree, the local stack (`local-stack/`: teak-api, the Core Worker and the WorkOS emulator in workerd, for `bun run dev` and the e2e suite), the Core Worker in development, the production smoke, cloud Docker helpers |
| `setup/` | `bun run setup` and `bun run doctor` |
| `env/` | The environment contract, its loader and targets, and the env and dotenv audits |
| `release/` | Release preparation, the lockstep version checks, and the scripts release workflows run with plain `node` |
| `cloudflare/` | Cloudflare checks and config: R2 lifecycle, WAF rules, the workflow RPC secret |
| `repo/` | Repository-wide checks: guide paths, skills, pinned actions, lockfiles, parity between surfaces |
| `seed/` | The demo account seed and the AI language check for seeded cards |
| `lib/` | Helpers several scripts share |
| `lint/` | Biome GritQL rules |
| `docs-assets/`, `store-assets/` | Docs screenshots and store screenshots |
| `clef-eval/` | Measures the Core Worker's AI decisions (link category, card type, visual styles) on labelled fixtures |
| `fixtures/` | Test fixtures |

Scripts in `release/` run on the pinned Node without Bun: no dependencies,
erasable TypeScript only (`erasableSyntaxOnly`), `.ts` extensions on imports.
Shared helpers and `pollUntil` for bounded waits are in
`release/release-cli.ts`.
