# Web app

Read "Web app" in `apps/docs/content/docs/(open-source)/workspaces.mdx` before changing this workspace; its "Data" paragraph says how reads, writes and optimistic updates work.

The web app is TanStack Start on Cloudflare Workers, and its APIs move fast. Before you write routes, loaders, server functions or middleware, read the skills that ship with the installed packages, which match their versions: start at `node_modules/@tanstack/react-start/skills/react-start/SKILL.md` (from the repository root), then load only the one for the boundary you're changing, such as `node_modules/@tanstack/router-core/skills/router-core/` for routing, loaders and search params.
