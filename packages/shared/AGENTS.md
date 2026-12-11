# @teak/shared

Plain TypeScript that the apps, the Workers, the SDK and the CLI import: constants, search, Markdown, the public API contract, the MCP catalog and other helpers more than one surface needs. Read "Shared code" in `apps/docs/content/docs/(open-source)/workspaces.mdx` first.

- No Worker or runtime dependencies: no `cloudflare:*` imports, bindings, Drizzle or framework code. Code only one workspace uses stays in that workspace.
- The app API contract (the function names, the stored tables' documents as `Doc`/`Id`, and `wireValue`) lives in `@teak/api` under `src/app`, as Effect Schemas. Shared code that needs a card's shape takes the fields it reads as a plain type rather than importing `Doc`.
- Tests go in `__tests__`, mirroring the source folders. `__tests__/fixtures` holds JSON cases the Swift and JUnit tests read too; add cases there when a ported behavior changes.
