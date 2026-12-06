# Search operators

A user leaves cards out with `-` before a word, phrase or filter, matches either side with uppercase `OR`, and groups with parentheses. It works in the search box, smart folders, the API's `q`, MCP, the CLI, and the Apple and Android apps, which send it as typed.

## Sub-features

- `ops-exclude`: `-` before a word, phrase or filter; not inside a word (`to-do`) or after a colon.
- `ops-or`: uppercase `OR` matches either side; lowercase `or` is a word.
- `ops-groups`: parentheses, auto-closed, at most 4 deep.
- `ops-suggest`: "Exclude" suggestions after `-`, and `OR` after a word.
- `ops-pills`: operators become pills ("−figma", "Tag −design") kept in the URL.
- `ops-hidden`: hidden cards show only through a positive `tag:hidden`.
- `ops-smart-folders`: operators saved in a smart folder, intersected with a typed search.
- `ops-shortcuts`: the `?` sheet's "Search" group lists the syntax.
- `ops-api`: the same in `GET /v1/cards?q=`, MCP `teak_v1_search_cards` and `teak search`.

## How to get to it (user POV)

- Search box (`/`), the `?` sheet, the pack's smart folders.
- Apple and Android: `apple-search-operators` in [apple](./apple.md), `android-search-operators` in [android](./android.md). Hints come from `packages/shared/search/suggestionHints.ts`.

## Driving it with e2e MCP

Preconditions: no seed makes the `search-operators` pack ([README](./README.md), "Seeding a pack"): make the cards a counted step reads by hand, or report it unreachable. The counts below assume that pack: 400 cards, folders "Inbox" and "Reading list", three smart folders.

Expected counts with that pack:

| Search, written as `#scenario-search-operators (…)` | Cards |
| --- | --- |
| `design` | 90 |
| `design -figma` | 60 |
| `#inspo -type:image` | 20 |
| `tag:fonts OR tag:type` | 55 |
| `(site:github.com OR site:gitlab.com) -is:archived` | 40 |
| `tag:hidden OR tag:fonts` | 45 (the 10 hidden diaries appear only here) |
| `-tag:hidden diary` | 0 |
| `"total due" -type:image` | 5 |
| `price:<100 OR price:>300` | 9 |

Steps:

- **Exclude.** `#scenario-search-operators design -figma`: no "Design in Figma"; Enter gives pills "design" and "−figma".
- **Suggestions.** `#scenario-search-operators -` shows "Exclude" (`-tag:` … `-is:`). Pick `-tag:`, `ins`, Enter: pill "Remove excluding tag inspo". ` O` after a word offers "OR Either side matches".
- **OR and groups.** Search each row in parentheses after the pack tag (a space binds tighter than `OR`) and compare counts.
- **Hidden.** `(tag:hidden OR tag:fonts)` shows "Hidden design diary"; `-tag:hidden diary` shows "Nothing found matching your filters".
- **Smart folders.** "Fonts or type" shows faded pills; typing `-tag:fonts` leaves only "Type specimen" (20). In "GitHub or GitLab", `is:archived OR repo` adds the archived repos.
- **Shortcuts.** `?`: "Search" lists ten rows.
- **API, CLI, MCP.** `GET $SITE/v1/cards?q=%23scenario-search-operators%20design%20-figma&limit=100` returns 60 across pages. `bun apps/cli/src/index.ts search '#scenario-search-operators (tag:fonts OR tag:type)' --all --json` returns 55. `bun apps/cli/src/index.ts search -tag:x` exits 2 with "To leave something out of a search, quote it". MCP `teak_v1_search_cards` with `q: "#scenario-search-operators -is:archived (site:github.com OR site:gitlab.com)"` returns 40.
- **Break it.** `--design`, `OR OR`, `(()`, `)design(`, `to-do`, `price:<-5`, `-like:x` and a 1,000-character `q` search without error.
- **End to end.** `bun run --cwd packages/tests e2e src/web/search-operators.e2e.ts`.
- **Clean up.** List ids with `GET $SITE/v1/cards?tag=scenario-search-operators&limit=100`, again with `&archived=only`, and `q=%23scenario-search-operators%20tag%3Ahidden` for the hidden 10, following `pageInfo.nextCursor`; trash them with `POST $SITE/v1/cards/bulk` (`"operation":"delete"`, 100 a call). List `&trashed=true` and `DELETE $SITE/v1/cards/<id>?permanent=true` each. Delete the smart folders, and "Inbox" and "Reading list" if the seed's `folders` count shows it made them (ids from `GET $SITE/v1/folders`). Never clean up by keyword.

## Gotchas

- `-design` also drops "designer".
- In a shell, quote searches with `-` and pass a leading one after `--` (`teak search -- -tag:old`).
- Pills reorder: `-figma design` becomes `design -figma`.
