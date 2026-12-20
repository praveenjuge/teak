// Escaping typed HTML outside code spans, without the Markdown parser: the
// stand-in editor uses it until `typedHtml.ts` (which needs it) has loaded.

const BACKTICKS = /`+/g;
const RAW_HTML_OR_AUTOLINK_START = /<([A-Za-z/!?][^<>\n]*)(>?)/g;

const escapeTags = (text: string) =>
  text.replace(
    RAW_HTML_OR_AUTOLINK_START,
    (_match, inner: string, close: string) =>
      `&lt;${inner}${close ? "&gt;" : ""}`
  );

export function escapeOutsideCodeSpans(text: string): string {
  const runs = [...text.matchAll(BACKTICKS)];
  let result = "";
  let last = 0;
  for (let open = 0; open < runs.length; open++) {
    const start = runs[open];
    const close = runs.findIndex(
      (run, index) => index > open && run[0].length === start[0].length
    );
    if (close === -1) {
      continue;
    }
    const end = runs[close].index + runs[close][0].length;
    result +=
      escapeTags(text.slice(last, start.index)) + text.slice(start.index, end);
    last = end;
    open = close;
  }
  return result + escapeTags(text.slice(last));
}
