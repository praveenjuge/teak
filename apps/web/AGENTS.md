Read "Web app" under "Working in each workspace" in `apps/docs/content/docs/(open-source)/architecture.mdx` before changing this workspace.

Read and write data with TanStack Query's own hooks and the factories in `src/lib/queries/` and `v1Mutation` (`src/lib/appQueries.ts`); the web calls only `/v1`; "Rules every change keeps" in `architecture.mdx` says how writes stay in order and what reads again after them.

The web app is TanStack Start on Cloudflare Workers, and its APIs move fast. Before you write routes, loaders, server functions or middleware, read the skills that ship with the installed packages, which match their versions: start at `node_modules/@tanstack/react-start/skills/react-start/SKILL.md` (from the repository root), then load only the one for the boundary you're changing, such as `node_modules/@tanstack/router-core/skills/router-core/` for routing, loaders and search params.
