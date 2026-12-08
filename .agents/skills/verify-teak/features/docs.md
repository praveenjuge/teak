# Docs site

teakvault.com's docs, built from `apps/docs/content` with Blume. Every page has a Markdown mirror at its URL plus `.md`, and `llms.txt` and `llms-full.txt` list the site for agents.

## Sub-features

- `docs-sidebar` (**Sidebar**): groups in `meta.ts` order; labels from `sidebar.label` or the title.
- `docs-images`: a framed 1600 × 1000 image on every page but Legal, Raycast, Mac and iPhone and iPad, and one per main section of Features; a click enlarges it. `scripts/screenshots` (docs target) makes them ([README](../../../../scripts/screenshots/README.md)); `bun test scripts/screenshots` checks each page has one with matching alt text.
- `docs-related`: two **Related pages** cards (`related` frontmatter). `docs-page` (**Page**). `docs-agent-visibility` (**Agent text**): `<Visibility for="agents">` text only in the `.md` mirror and `llms-full.txt`.
- `docs-header` (**Header**, on marketing, docs, changelog and API reference): the build fails if a page ships it without its script and CSS (`apps/docs/scripts/check-header-visibility.ts`).
- `docs-links` (**Links**): `blume validate --strict`, `blume audit`.
- `docs-blog` (**Blog**): posts are `content/blog/*.mdx` (`type: blog`, `mode: center`), byline from `components/BlogPostHeader.astro` (Blume's `PageHeader` slot); `bun test scripts/screenshots` checks covers.

## How to get to it (user POV)

- Locally: `bun run dev docs` (or `bun run --cwd apps/docs dev`), then `<docsOrigin>/docs` (the `docs` port from `bun run dev --status`).
- Production: `https://teakvault.com/docs`. Each push to `main`, Workers Builds runs `bun run build` and `bun run deploy` in `apps/docs` to the `teak-site` Worker (`apps/docs/wrangler.jsonc`), which serves the assets and answers `Accept: text/markdown` from `apps/docs/worker.ts`; www redirects to the apex.
- Markdown: e.g. `/docs/testing.md`.
- Built site: `bun run --cwd apps/docs build:site`, then `bunx blume preview` in `apps/docs`.

## Driving it with e2e MCP and curl

**Proved by** `bunx e2e run src/docs/crawl.e2e.ts src/docs/pages.e2e.ts src/docs/meta.e2e.ts` from `packages/tests` (Links).

Precondition: the docs dev server answers `200` at `/docs`.

- **Sidebar.** `<docsOrigin>/docs/architecture`: "Welcome to Teak", "Features", "Support", then "Apps" (Mac, iPhone and iPad, Android, Browser Extensions, Raycast, CLI), "Data" (Import, Export), "Developers" (API, API Quickstart, TypeScript SDK, MCP, WebMCP, AI Agents), "Open Source" (Development, Architecture, Testing, Adding a Feature, Translating, Self-Hosting), "Legal", each with an icon; the current page highlighted, breadcrumb names the group, headings keep full titles ("Mac App", "Command Line").
- **Page.** Heading = `title`, description shown, "On this page" lists the H2s. Dark (`colorScheme: "dark"`) and 390px: `document.documentElement.scrollWidth` ≤ window width; wide tables scroll in their box.
- **Images.** `/docs/architecture`: an `img` in `article.prose` under the first paragraph whose alt starts "Teak's apps talk to the Core Worker"; `tap` enlarges it. `/docs/features`: the open card image has markers 1 to 3, and the list names Tags, Summary, Colors.
- **Agent text.** `/docs/testing` has no "Notes for agents"; `curl -s <docsOrigin>/docs/testing.md | grep "Notes for agents"` finds it.
- **Header.** `/docs/testing` and `/`: "Login", "Register", no visible "Open Teak". With cookie `teak_session_hint=1`, after reload only "Open Teak". Never all three.
- **Blog.** `<docsOrigin>/blog`: heading "Blog", **Subscribe with RSS** → `/blog/rss.xml`, cards (cover, "October 27, 2026", title, description) newest first. A post: cover, "<date> · Praveen Juge" above the title, no sidebar or previous/next, two **Related pages**. `curl -s <docsOrigin>/blog/rss.xml` (build or preview) lists posts. 390px: one column. Footers (not the header) link **Blog**.
- **Hosting.** After a deploy: `curl -sI https://teakvault.com/docs/api` 200 with `strict-transport-security`, `x-frame-options: DENY`, `access-control-allow-origin: *` once each; `/docs/api/` 307 to `/docs/api`; `https://www.teakvault.com/pricing` 308 to the apex; `/docs/skills` 301 to `/docs/ai-agents`; `/reference/operations/deletecard` 301 to `/reference/operations/delete-card` (`apps/docs/lib/referenceRedirects.ts`). `bun run build` writes `dist/_headers` (`apps/docs/scripts/security-headers.ts`) and `dist/_redirects`. `curl -s https://teakvault.com/robots.txt` matches `apps/docs/public/robots.txt` (`Disallow` for `/api/v1/`, `/mcp`, `/v1`, `/*public/fonts/`; the daily `e2e:docs` probe checks them).
- **Markdown negotiation.** Build (dev server stopped), then `bun x wrangler dev --local` in `apps/docs`. `curl -si -H 'Accept: text/markdown' <origin>/docs/testing`: 200, `content-type: text/markdown`, `vary: accept`, site headers; `/no-such-page` 404 with Markdown; `/pricing` 406, but 200 HTML for `Accept: text/markdown, text/html;q=0.9`. Without the header: HTML with `vary: accept`. `bun test lib` covers it.

## Gotchas

- In a shallow clone, `blume validate --strict` (and the pre-commit hook) fails with `BLUME_SHALLOW_GIT_HISTORY` for a new or moved page; run `git fetch --unshallow origin` once.
- The build refuses while the dev server runs: stop it, or `blume build --isolated`.
- The dev server doesn't serve `llms.txt` or `llms-full.txt`; use a build (`apps/docs/dist`) or preview.
- Group folders like `(open-source)` add no URL segment; renaming a file changes its URL, so add a redirect in `blume.config.ts`.
- `bun run dev` answers `Accept: text/markdown` itself, `blume preview` returns HTML, and neither runs `worker.ts`: check 404 and 406 against `wrangler dev`.
- `/api` and `/mcp` on the docs dev server proxy to `TEAK_DEV_API_URL` (the Core Worker's `/api`; [api-cli-mcp](./api-cli-mcp.md#api-cli-and-mcp)).
