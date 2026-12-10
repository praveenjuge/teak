# @teak/shared

Plain TypeScript that the apps, the Workers, the SDK and the CLI import: constants, search, Markdown, the public API contract, the MCP catalog and other helpers more than one surface needs. Read "Shared code" in `apps/docs/content/docs/(open-source)/workspaces.mdx` first.

- No Worker or runtime dependencies: no `cloudflare:*` imports, bindings, Drizzle or framework code. Code only one workspace uses stays in that workspace.
- The app API contract lives here: `appApiContract.ts` names the backend functions and the ones pre-1.1.0 store builds call (`APP_API_ROUTES`), and `appFunctions.ts`, `model.ts` (`Doc`, `Id`) and `appTypes.ts` give their arguments, results and documents. They were frozen from the old backend's types and are edited by hand now: change one in the same pull request as the backend code that answers it (`apps/core-worker/src/backend`).
- `wireValue.ts` is the JSON the app API carries (sorted keys, `$integer`, `$bytes`, `$float`) and the raw metadata the card pipeline keeps in R2. Apple and Android builds older than 1.1.0 still read and write the same bytes through the app API, so keep its output byte-identical until those builds are gone; current native source calls `/v1` instead.
- `appError.ts` (`AppError`) is how a function's expected failure crosses the wire.
- Tests go in `__tests__`, mirroring the source folders. `__tests__/fixtures` holds JSON cases the Swift and JUnit tests read too; add cases there when a ported behavior changes.
