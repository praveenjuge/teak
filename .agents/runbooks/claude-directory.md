# Claude directory listing

Last reviewed: 2026-12-07

Teak has two paired listings in Claude's directory, managed by Praveen at
<https://claude.ai/directory/manage>: the MCP connector
(`https://teakvault.com/mcp`) and the plugin (`plugins/teak`, mirrored to
`praveenjuge/teak-plugin`). Listing text, categories and screenshots live in
the portal; change them there. Escalations: `mcp-review@anthropic.com`
(connector), `directory@anthropic.com` (plugin or listing ownership).

## Updating the connector

Tool changes sync from the server. When tools, sign-in or the card view
change:

1. Keep what review checked: every tool has a `title` and
   `readOnlyHint`/`destructiveHint` (`packages/shared/mcp/catalog.ts`),
   deletes need `confirm: true`, names stay under 64 characters, and the card
   view (`ui://teak/cards.html`, `apps/core-worker/mcp-app`) makes no network requests
   and allows images from `files.teakvault.com` only.
2. Check OAuth discovery still advertises Client ID Metadata Documents,
   `none` token auth, PKCE `S256` and a `registration_endpoint`:

   ```bash
   curl -s https://teakvault.com/.well-known/oauth-protected-resource/mcp
   curl -s "$(curl -s https://teakvault.com/.well-known/oauth-protected-resource/mcp | jq -r '.authorization_servers[0]')/.well-known/oauth-authorization-server" \
     | jq '{client_id_metadata_document_supported, token_endpoint_auth_methods_supported, code_challenge_methods_supported, registration_endpoint}'
   ```

3. Add `https://teakvault.com/mcp` as a custom connector in a Claude
   organization, sign in, and call each tool family (search, get, create,
   update, favorite, archive, tags, folders, highlights, delete to Trash,
   restore). The card view must render for search, get, list favorites and
   create. Repeat in Claude Code
   (`claude mcp add --transport http teak https://teakvault.com/mcp`) and the
   MCP Inspector.
4. If reviewers need to sign in again, reseed their production account with
   `TEAK_API_KEY=... bun --no-env-file run scripts/seed/seed-demo-account.ts`
   (safe to re-run; revoke the key afterwards). Its password stays in the
   password manager.

## Updating the plugin

- Edit it only in `plugins/teak`; its `version` moves with every release
  (`.agents/runbooks/releases.md`).
- Check it with `claude plugin validate ./plugins/teak`;
  `scripts/repo/claude-plugin.test.ts` checks its tool names and server URL.
- `.github/workflows/claude-plugin-sync.yml` pushes
  `git subtree split --prefix plugins/teak` to the mirror on every `main`
  push that touches it (deploy key in the `TEAK_PLUGIN_DEPLOY_KEY` secret),
  and the directory picks it up through the mirror's push webhook. A hand
  push to the mirror breaks the next sync: reset the mirror to the split,
  don't force it from the workflow.
