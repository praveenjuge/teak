# Teak for ChatGPT and Codex

Last reviewed: 2026-12-14

## Build and test

Run `bun run plugin:openai` from the repo root. Upload only `dist/openai/teak.zip`.
The build uses the Claude plugin's release version, author, links, icon, skill and server URL.
Edit listing copy, review cases and OAuth settings in `scripts/repo/openai-plugin.ts`.
The ZIP contains no reviewer credentials.

Run `bun test scripts/repo/openai-plugin.test.ts scripts/repo/claude-plugin.test.ts`.
Check the [local install](../skills/verify-teak/features/api-cli-mcp.md) and sign in to Teak
in a new Codex session. Keep the marketplace directory outside temporary checkouts for a
persistent install. In ChatGPT developer mode, connect `https://teakvault.com/mcp` with OAuth
for a prepublication test. Use a separate profile for review.

## Prepare the reviewer library

1. Sign up at <https://app.teakvault.com> with an empty dedicated inbox alias and a unique
   password. Verify the address. Store the password in a password manager. Test a fresh
   browser sign-in with only the email and password. If it needs an inbox code, SSO or MFA,
   resolve reviewer access before submitting. Keep personal account protections intact.
2. In that account, create a temporary key under Settings → Integrations → API keys.
   In zsh, use a hidden prompt in a subshell. Confirm the dry run shows an empty demo
   library and you are using the review account before typing yes.

   ```zsh
   (
     read -rs 'TEAK_API_KEY?Reviewer key: '
     echo
     export TEAK_API_KEY
     bun run seed demo --api https://teakvault.com/api || exit 1
     read 'answer?Seed this reviewer account? Type yes: '
     [[ "$answer" == yes ]] || exit 0
     bun run seed demo --api https://teakvault.com/api --apply &&
       bun run seed demo --api https://teakvault.com/api
   )
   ```

3. Revoke the key even if seeding failed. Check that the last run reports no missing cards.
   Let previews finish. Verify the eight cases from the ZIP in fresh conversations.
   Supply the login only in the dashboard's private reviewer fields.

## Recording script

Use the demo library throughout. Hide credentials, account menus, other tabs and notifications.
Capture real responses and approvals. Pause for sign-in and resume on the connected screen.

| Time | Show | Say |
| --- | --- | --- |
| 0–15s | ChatGPT desktop, Teak connected. Ask “Find the cards tagged typography in Teak.” | “These are references I saved in Teak. I can open Helvetica or International Typographic Style straight from the results.” |
| 15–30s | Open one result in Teak, then return and ask “What did I write on my Dieter Rams link in Teak?” | “I can also retrieve my own notes. This one is a reminder for our redesign review.” |
| 30–45s | Ask “Save this note in Teak with the tag redesign: Compare the two navigation drafts on Friday.” Approve the save and show the new card. | “I can save a decision from this conversation and tag it for later.” |
| 45–60s | In Codex ask “Show my five most recent Teak cards.” Show the new note. | “When I switch to Codex, the same note is already in my library.” |
| 60–75s | ChatGPT mobile, ask “Which links have I starred in Teak?” Open a favorite. | “I can revisit my favorites on my phone too.” |
| 75–90s | Ask to delete just the Friday demo note. Show the confirmation and decline. | “Teak asks before moving this card to Trash. I can keep it by declining.” |

Test the recording link signed out. Avoid showing any private links outside the demo.
Remove only the recording's sample note after filming.

## Submit

1. Use the verified personal organization and an eligible project in the
   [Plugins dashboard](https://platform.openai.com/plugins). Check for an existing Teak
   submission before uploading. Select remote MCP, review the imported Productivity listing,
   five positive cases, three negative cases and release notes.
2. The owner completes domain verification at
   `https://teakvault.com/.well-known/openai-apps-challenge` using the portal's exact text.
   Connect the hosted server, complete OAuth, then scan the live tools after any pending
   server changes have shipped. Check all tool hints against the live behavior, including
   overwrites and deletes. Supply explanations if requested. Resolve skill scan findings.
3. Add the recording URL and private demo login. The owner reviews publication settings,
   availability and legal attestations. Submit for review and record the resulting status.
   Publishing after approval is a separate decision.

See [submission](https://developers.openai.com/plugins/deploy/submission),
[validation](https://developers.openai.com/plugins/deploy/submission-errors) and
[guidelines](https://developers.openai.com/plugins/app-guidelines).
