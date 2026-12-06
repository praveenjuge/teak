# Folder rules

A manual folder can have rules: tags every card in it gets, and a search whose matches are filed into it. Saving a rule runs it on active and archived cards (not Trash); new cards are filed once Teak has read them. A run can be undone for a day. Smart folders and new folders have no rules.

## Sub-features

- `folder-rules-edit`: "Add a rule", tags and an auto-file search.
- `folder-rules-tags`: tags for current and future cards.
- `folder-rules-autofile`: matches filed now and after AI tagging.
- `folder-rules-run-undo`: Undo on the toast and "Undo last run".
- `folder-rules-guards`: `like:`/`mood:` refused, hidden-tag warning, hand removals stick.
- `folder-rules-api`: rules in the API, CLI and MCP ([API, CLI and MCP](./api-cli-mcp.md), "Folder rules").

## How to get to it (user POV)

- A folder's "Edit folder" (or sidebar "More for <name>" → "Edit…") → "Add a rule".

## Driving it with e2e MCP

Preconditions: a local stack with the fake AI (no `bunx wrangler login`), which tags new text cards. **Auto-file** and **Guards** use Convex's `folder-rules` pack, which no local stack seeds ([README](./README.md), "Seeding a pack"): make the folder by hand with the rules the step reads, or report it unreachable.

- **Edit.** "Edit folder" on "Start here": Name, Color, "Add a rule", no rule fields. "Add a rule" shows "Add these tags" (focused) and "Auto-file cards that match". Cancel.
- **Tags and undo.** "Add a rule", `type` `verify-<run-id>` into "Add these tags", "Save" without Enter: toast "Updated 8 cards in Start here" with "Undo"; a card has the tag. Reopen: the tag is a chip, "Last run updated 8 cards." and "Undo last run". Tap it: "Undid the rules run for Start here" (no Undo button); after reload the tag is gone.
- **Auto-file.** "Rules: typography" shows `tag:typography` and "2 cards match" and holds both. From Everything save "Sourdough focaccia verify-<run-id>": within seconds "Rules: sourdough" holds it, tagged `recipe`.
- **Guards.** "Rules: private" warns "Cards in this folder will be hidden from your library, because of the tag secret." `mood:calm` in the search: "Folder rules can't use like: or mood:…", "Save" disabled. A card removed from "Rules: sourdough" stays out after tagging.
- **Smart folders.** Edit… has only Name, Search and Color.
- **End to end.** `bunx e2e run packages/tests/src/web/folder-rules.e2e.ts`.

Cleanup: remove the marker chip from "Start here" and Save, undo any open run, delete the focaccia card for good.

## Gotchas

- Only changing tags or search runs rules; adding only a tag runs just the tags.
- The count checks your 500 newest cards ("N of your newest cards match" past that).
- Undo lasts 24 hours and only takes back what's still true.
- Real Workers AI picks its own tags, so auto-file results vary.
