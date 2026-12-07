# Pinned cards

A user pins up to 12 cards into a "Pinned" row above Everything from a card's menus, the `P` key, the API, MCP, SDK or CLI, and reorders the row by dragging or `Alt` with an arrow key. Only the web app pins; native apps only suggest `is:pinned`.

## Sub-features

- `pin-toggle`: "Pin to top" / "Unpin" in card menus, or `P`; not for archived or trashed cards.
- `pin-strip`: the "Pinned" row on Everything with Newest sort and no search or filter.
- `pin-mark`: a corner pin on pinned cards outside the row.
- `pin-reorder`: drag, or `Alt+←` / `Alt+→`, announced and kept on reload.
- `pin-limit`: a 13th pin is refused with a toast.
- `pin-lifecycle`: archive or Trash unpins; that toast's Undo re-pins in place.
- `pin-search`: `is:pinned` (`is:pin`, `is:pins`) and `-is:pinned`, suggested after `is:` on every app.
- `pin-api`: `PATCH /v1/cards/:id/pin`, `GET /v1/cards?pinned=true`, `PUT /v1/cards/pinned/order`; MCP `teak_v1_set_card_pinned`, `teak_v1_list_pinned_cards`, `teak_v1_reorder_pinned_cards`; `teak pin`, `teak cards pins`; WebMCP `teak_v1_set_card_pinned` (the same catalog tool, in the web app).
- `pin-export`: `isPinned` and `pinPosition` in exports; archive imports re-pin up to 12.

## How to get to it (user POV)

- Right-click or "More actions" on a card → "Pin to top", or `p`. Search `is:pinned`.

## Driving it with e2e MCP

Preconditions: notes `verify-<run-id> one`, `two`, `three`; for the cap, 13 more via `POST /v1/cards/bulk` (`operation: "create"`); a key from `scripts/api-key.ts mint`.

Steps:

- **Pin from the menu.** `right_click` "Text: verify-<run-id> one" → "Pin to top": it moves into region "Pinned"; `GET $SITE/v1/cards?pinned=true` has it with `isPinned: true`.
- **Pin with P.** Focus "two", `p`; open "three", `p`, close: the row reads three, two, one.
- **Reorder.** Focus the first in "Pinned cards", "Alt+ArrowRight" twice: two, one, three; status "Moved to position 3 of 3."; same after reload and in `teak cards pins`. A drag doesn't open the card on drop.
- **Where the row shows.** A search, View → "Oldest first" or Favorites hides the row; searched notes show the corner pin.
- **Search.** `is:pinned verify-<run-id>` lists three; `verify-<run-id> -is:pinned` none; `is:` suggests "Pinned".
- **Cap.** Pin bulk cards with `PATCH /v1/cards/<id>/pin` `{"isPinned":true}` until `400 PIN_LIMIT_REACHED`; `p` on another card: "You can pin up to 12 cards. Unpin one first.", row unchanged.
- **Lifecycle.** Archive the middle pin (`e`), Undo on "Archived 1 card": back in the middle after reload. Archive and unarchive from Archive: not pinned. Trash the last pin, Undo on "Moved 1 card to Trash": back last. Restore from Trash: not pinned.
- **API, CLI, MCP.** `PUT $SITE/v1/cards/pinned/order` with every pinned id reversed: 200 in that order, the web row follows live; one id missing: `400 INVALID_INPUT`. `bun apps/cli/src/index.ts unpin <id>` prints the card without "pinned".
- **Export.** `cards.json` has `isPinned` and `pinPosition`.
- **End to end.** `bun run --cwd packages/tests e2e src/journey/03-api.e2e.ts src/journey/04-cli.e2e.ts src/journey/05-mcp.e2e.ts`.
- **Clean up.** `teak unpin <id>` each, then delete the run's cards permanently.

## Gotchas

- Grid arrow keys don't reach row cards; Tab does.
- Right after pinning, the grid can drop a card a moment before the row shows it.
- A card hidden by `secret` or `hidden` counts toward 12 but isn't shown.
