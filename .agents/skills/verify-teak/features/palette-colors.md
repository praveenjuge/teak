# Palette colors

A palette card's colors can be added and removed after saving, in the card dialog and through the API, MCP, SDK and CLI. Color search follows at once; the AI summary and tags don't refresh.

## Sub-features

- `palette-add`: "Add color" takes `#RGB` or `#RRGGBB`, saved as `#RRGGBB`.
- `palette-remove`: "Remove #…" or right-click, with Undo; every copy goes.
- `palette-limits`: 1–12 colors; trashed cards and non-palettes can't change.
- `palette-search`: an added color finds the card, a removed one doesn't.
- `palette-api`: `addColors` / `removeColors` on `PATCH /v1/cards/<id>`, MCP `teak_v1_update_card`, SDK `cards.update`, `teak cards update --add-color/--remove-color`; removes apply first.

## How to get to it (user POV)

- Open a palette card; "Add color" sits under the swatches. Apple and Android: [Apple app](./apple.md), [Android app](./android.md).

## Driving it with the e2e MCP server and the CLI

- **Make a palette.** Save `#E63946 #F1FAEE #457B9D verify-<run-id>`; about 30 s later it's "Palette: …". Never edit a seeded palette.
- **Add.** "Add color": "Pick a color" (`#ff5500`), focused "Hex code", "Add" disabled. "teal-ish" → "Enter a hex code, such as #FF5500". "2a9d8f" → picker `#2a9d8f`; Enter adds "Copy #2A9D8F". "#E63946" → "#E63946 is already in this palette".
- **Remove and Undo.** Hover shows "×"; right-click has "Remove color". Remove "#457B9D": toast "Removed #457B9D Undo"; tap Undo within 10 s: it returns last.
- **Search.** Remove it again; `#2A9D8F` + Enter shows chip "Remove #2A9D8F" and the palette; `/?color=457b9d` finds nothing.
- **Limits.** With the dialog open, fill to 12 via the CLI: swatches arrive live and "Add color" goes. At one color no remove control is left.
- **CLI and API.** With `TEAK_API_URL` (`urls.apiOrigin`) and `TEAK_API_KEY` ([api-cli-mcp](./api-cli-mcp.md); on the E2E stack `createApiAccount` from `packages/tests/src/helpers/app.ts`): `bun apps/cli/src/index.ts cards update <id> --add-color 264653 --add-color "#eaac8b" …` until `cards get <id>` lists 12. One more exits 1 "A palette holds up to 12 colors"; `PATCH` `{"removeColors":["#EAAC8B"],"addColors":["#000000"]}` swaps (200). `--add-color teal` exits 2; a text card answers 400 `TYPE_MISMATCH`; removing the last color 400 `INVALID_INPUT` "A palette needs at least one color".
- **MCP.** `teak_v1_update_card` lists `addColors`/`removeColors`; a `removeColors` call answers "Card updated" with the new `colors`.
- **Cleanup.** Delete the palette forever; revoke the key.

## Gotchas

- Plain text `#2A9D8F` (from `?q=`) searches the card's text, not its colors.
- The toast waits for the server; slow drivers can miss its 10 s.
- Escape outside the popover closes the dialog.
