// Apart from markdown.ts, which imports `effect`, so constants.ts stays plain
// for the docs site's browser code.
export const MARKDOWN_CONTENT_TOO_LARGE_MESSAGE =
  "Text card content must not exceed 512 KiB when encoded as UTF-8.";
export const MARKDOWN_INVALID_UTF8_MESSAGE =
  "Markdown uploads must contain valid UTF-8 text.";
