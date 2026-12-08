# Markdown editor

Web uses the editorcn block editor with Tiptap's Markdown extension; the
component still takes and emits Markdown strings, so other surfaces keep their
contracts.

`@editorcn/block-editor` is pinned to **0.6.2**. Teak renders its own
menus, so it skips editorcn's Tailwind `theme.css` and `@source` setup; the
content element carries `editorcn-content` and `data-preset="block"`, which
editorcn's `style.css` needs for block typography. Tiptap packages are pinned
together to **3.35.0**. Keep the compatibility corpus and browser journeys green when
upgrading the beta Markdown extension. See the
[editorcn](https://www.rtecn.space/docs) and
[Tiptap Markdown](https://tiptap.dev/docs/editor/markdown) docs.

## Preservation

Opening or selecting a note never rewrites its string. A document opens as
rich blocks only after schema validation and an independent Markdown semantic
comparison; rich edits may normalize syntax. Frontmatter, reference
definitions, image references, raw HTML, unsafe links and unsupported syntax
stay as literal text in the same editor and serialize verbatim. There is no
source mode. The editor never loads images.

Pastes are plain text: supported Markdown becomes blocks, the rest literal
text. Links allow only HTTP/HTTPS. Transactions over 512 KiB (UTF-8) are
rejected.

## Tables

Top-level GFM tables open as rich tables (`@tiptap/extension-table`). A table
stays literal with column alignment (`:---`), uneven rows, HTML in a cell, or
inside a quote or list. A cell holds one line of inline text (a line break
becomes a space), and tables stay top-level (`tableEditing.ts`). The `[[`
card-link menu is off in cells: a link's `|` would be escaped, and parsers
outside the editor don't read `\|`.

`/table` inserts a 3×3 table with a header row (after the whole block in a
list or quote). Tab and Shift+Tab move between cells; Tab in the last cell or
Enter in the last row adds a row; Backspace in an empty table removes it. The
⋯ button (Alt+F10 from a cell) adds and deletes rows and columns, and deletes
the table. Limits: 20 columns, 200 rows; the header row and last column stay.
No merging, alignment or resizing.

Slash commands, standard formatting shortcuts and Cmd/Ctrl K for links work.
There are no block movement controls. Cmd/Ctrl Enter saves; Cmd/Ctrl E opens
Focus where supplied. A ticked task moves below the open items in its list,
and back when unticked, in one undo step. Composer fullscreen close returns to
the unsaved compact draft.

## Verification

The browser specs run on the E2E suite's local stack and clean up their own
accounts and cards. Never use production credentials.

```sh
bun test apps/web/src/components/text-editor/__tests__
cd packages/tests && bun run e2e src/web/markdown-editor-*.e2e.ts
```

A failed spec names its trace page under
`packages/tests/.e2e/chromium/results/`. Silent loss, unexpected writes,
unsafe execution or a failed required journey block shipping.
