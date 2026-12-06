# @teak/shared

Plain TypeScript that the apps, the Workers, the SDK and the CLI import: constants, search, Markdown, the public API contract, the MCP catalog and other helpers more than one surface needs. Read "Shared code" under "Working in each workspace" in `apps/docs/content/docs/(open-source)/architecture.mdx` first.

- No Worker or runtime dependencies: no `cloudflare:*` imports, bindings, Drizzle or framework code. Code only one workspace uses stays in that workspace.
- The app API and workflow RPC contract lives here: `appApiContract.ts` lists the functions the apps call, and `appFunctions.ts`, `rpcFunctions.ts`, `model.ts` (`Doc`, `Id`) and `appTypes.ts` give their arguments, results and documents. They were frozen from the old backend's types and are edited by hand now: change one in the same pull request as the backend code that answers it (`apps/core-worker/src/backend`).
- `wireValue.ts` is the JSON the app API and workflow RPC carry (sorted keys, `$integer`, `$bytes`, `$float`). The Apple and Android apps read and write the same bytes, so keep its output byte-identical.
- `appError.ts` (`AppError`) is how a function's expected failure crosses the wire.
- Tests go in `__tests__`, mirroring the source folders. `__tests__/fixtures` holds JSON cases the Swift and JUnit tests read too; add cases there when a ported behavior changes.
