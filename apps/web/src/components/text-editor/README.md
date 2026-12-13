# Markdown editor traps

Teak supplies its own menus. Keep `editorcn-content` and `data-preset="block"` for editorcn typography without importing its Tailwind theme.

Tiptap can normalize unsupported Markdown on load. Preserve the original string until an edit and check the compatibility corpus in `apps/web/src/components/text-editor/__tests__` before upgrading. In table cells a card link's pipe would be escaped, which other clients cannot parse.

Exercise `packages/tests/src/web/note-tables.e2e.ts` and the Markdown editor journeys after a serializer change.
