# scripts

Repository scripts, each test beside the script it covers. It is the
`@teak/scripts` workspace, so Turbo runs its `typecheck`, `lint` and `test`
with the rest; its tests also cover `apps/apple/tests` and
`apps/android/tests`. The checks in `repo/` read the whole tree, so the `test`
task's inputs (`turbo.json`) are every file outside build output. Other
workspaces import these modules as `@teak/scripts/<path>`.

| Folder | What's there |
| --- | --- |
| `dev/` | `bun run dev` and the stack it runs: ports per worktree, the local stack (`local-stack/`: the Core Worker and the WorkOS emulator in workerd, for `bun run dev` and the e2e suite), the production smoke, cloud Docker helpers |
| `setup/` | `bun run setup` and `bun run doctor` |
| `env/` | The dotenv loader and targets, the web `.env.local` check, and the list of GitHub secrets and app build values (`build-values.ts`) |
| `release/` | Release preparation, the lockstep version checks, and the scripts the release workflows run (Effect programs, run with Bun) |
| `cloudflare/` | Cloudflare checks and config: R2 lifecycle, WAF rules, the self-host deploy |
| `repo/` | Repository-wide checks: guide paths, skills, pinned actions, lockfiles, parity between surfaces |
| `seed/` | Teak's sample libraries (`demo`, `showcase`) and the SDK seeder: `bun run seed <set>` |
| `lib/` | Helpers several scripts share |
| `ci/` | The logic the GitHub workflows run, as tested Effect scripts, so the YAML only calls them: the 100% Effect gate (`effect-gate.ts`, its baseline `effect-gate.json`), Version Tag (`version-tag.ts`), Unit Tests' path-filter base and renderer (`last-passing-commit.ts`, `renderer.ts`), the plugin mirror (`claude-plugin-sync.ts`), and the npm, extension, Android and Apple releases (`npm-release.ts`, `extension-release.ts`, `android-release.ts`, `apple-release.ts` with `apple/`). `actions.ts` has step outputs, the job summary and `exec`. |
| `lint/` | Biome GritQL rules |
| `screenshots/` | Store and docs screenshots: one tool with a `store` and a `docs` target (`bun run screenshots`) |
| `fixtures/` | Test fixtures |

Scripts in `release/` run on the pinned Node without Bun: no dependencies,
erasable TypeScript only (`erasableSyntaxOnly`), `.ts` extensions on imports.
Shared helpers and `pollUntil` for bounded waits are in
`release/release-cli.ts`.
