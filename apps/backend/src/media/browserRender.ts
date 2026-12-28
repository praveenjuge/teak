import { Effect, Schema } from "effect";
import { errorMessage } from "../errors";
import {
  InvalidOpInput,
  OpFailure,
  OpInternal,
  opError,
} from "../ops/opFailure";
import { boundedText, opInput } from "../ops/opParams";
import {
  FILES_SCRAPE_LIMITS,
  FILES_SCREENSHOT_SIZE,
  type FilesScrapeResult,
  SCREENSHOT_CLEANUP_CSS,
} from "../protocol";
import { FILES_LINK_PAGE_MAX_BYTES } from "../protocol/linkPage";

const ACTION_TIMEOUT_MS = 30_000;
const SCRAPE_TIMEOUT_MS = 10_000;
const MAX_SCRAPE_CHARS = 8 * 1024 * 1024;

/** The part of the Browser Run binding a render uses. */
export type QuickActions = Pick<BrowserRun, "quickAction">;

/**
 * Pages are untrusted, so a render reaches no network. Quick Actions abort
 * every request the page itself makes, which leaves out sockets, prefetches and
 * anything a popup loads. The policies below, no scripts for a screenshot and a
 * sandboxed frame for a scrape stop those.
 */
const OFFLINE = {
  actionTimeout: ACTION_TIMEOUT_MS,
  rejectRequestPattern: [".*"],
  viewport: FILES_SCREENSHOT_SIZE,
} satisfies BrowserRunBaseOptions;

const policy = (content: string) =>
  `<meta http-equiv="Content-Security-Policy" content="${content}">`;

const SCREENSHOT_POLICY = policy(
  "default-src 'none'; img-src data:; style-src 'unsafe-inline' data:; font-src data:"
);
const SCRAPE_POLICY = policy(
  "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'"
);

const quickAction = Effect.fnUntraced(function* (
  run: () => Promise<Response>
): Effect.fn.Return<Response, OpFailure | OpInternal> {
  const response = yield* Effect.tryPromise(run).pipe(
    Effect.tapError(({ cause }) => logUnavailable(errorMessage(cause))),
    Effect.mapError(() => new OpFailure("browser_unavailable"))
  );
  if (response.ok) {
    return response;
  }
  const detail = yield* Effect.tryPromise(() => response.text()).pipe(
    Effect.orElseSucceed(() => "")
  );
  const message = `Browser Run ${response.status}: ${detail.slice(0, 500)}`;
  if (response.status === 429 || response.status >= 500) {
    yield* logUnavailable(message);
    return yield* new OpFailure("browser_unavailable");
  }
  return yield* new OpInternal({ cause: new Error(message) });
});

const logUnavailable = (message: string) =>
  Effect.logWarning("[backend] Browser Run unavailable", { message });

export const decodeHtmlParam = Effect.fnUntraced(function* (
  value: unknown
): Effect.fn.Return<string, OpFailure> {
  if (typeof value !== "string" || !value) {
    return yield* new InvalidOpInput("invalid_html");
  }
  const compressed = yield* Effect.try({
    try: () => Uint8Array.fromBase64(value),
    catch: () => new InvalidOpInput("invalid_html"),
  });
  const reader = new Blob([compressed])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"))
    .getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value: chunk } = yield* Effect.tryPromise({
      try: () => reader.read(),
      catch: () => new InvalidOpInput("invalid_html"),
    });
    if (done) {
      break;
    }
    total += chunk.byteLength;
    if (total > FILES_LINK_PAGE_MAX_BYTES) {
      yield* Effect.tryPromise(() => reader.cancel()).pipe(Effect.ignore);
      return yield* new OpFailure("source_too_large");
    }
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
});

// A binding call carries 32 MiB, and a string with any character past U+00FF,
// such as a curly quote, takes two bytes for each character.
const MAX_TWO_BYTE_CHARS = 15 * 1024 * 1024;
const PIECE_CHARS = 1024 * 1024;
const STYLE_TAG_OR_WIDE_CHAR =
  /<\/?[Ss][Tt][Yy][Ll][Ee]\b|[\ud800-\udbff][\udc00-\udfff]|[\u0080-\uffff]/g;

/**
 * A page too long to send as it is, in ASCII: wide characters become escapes
 * that CSS reads inside a `<style>` and HTML reads elsewhere. It goes piece by
 * piece, through bytes, because a string stays two bytes wide when edited.
 */
const asciiIfLong = (html: string) => {
  if (html.length <= MAX_TWO_BYTE_CHARS) {
    return html;
  }
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const pieces: string[] = [];
  let inStyle = false;
  let from = 0;
  while (from < html.length) {
    // Neither a tag's start nor a surrogate pair spans a ">".
    const close = html.indexOf(">", from + PIECE_CHARS);
    const end = close === -1 ? html.length : close + 1;
    const piece = html
      .slice(from, end)
      .replace(STYLE_TAG_OR_WIDE_CHAR, (match) => {
        if (match.startsWith("<")) {
          inStyle = !match.startsWith("</");
          return match;
        }
        const code = match.codePointAt(0)?.toString(16);
        return inStyle ? `\\${code} ` : `&#x${code};`;
      });
    pieces.push(decoder.decode(encoder.encode(piece)));
    from = end;
  }
  return pieces.join("");
};

/**
 * The policy has to come before anything of the page's, and a page without its
 * doctype first would render in quirks mode.
 */
const screenshotDocument = (html: string) => {
  const doctype = /<!doctype[^>]*>/iu.exec(html.slice(0, 1024))?.[0] ?? "";
  return asciiIfLong(`${doctype}${SCREENSHOT_POLICY}${html}`);
};

export const captureHtmlScreenshot = Effect.fnUntraced(function* (
  browser: QuickActions,
  html: string
): Effect.fn.Return<Uint8Array, OpFailure | OpInternal> {
  const response = yield* quickAction(() =>
    browser.quickAction("screenshot", {
      ...OFFLINE,
      addStyleTag: [{ content: SCREENSHOT_CLEANUP_CSS }],
      html: screenshotDocument(html),
      screenshotOptions: { quality: 80, type: "jpeg" },
      setJavaScriptEnabled: false,
    })
  );
  return new Uint8Array(
    yield* Effect.tryPromise({
      try: () => response.arrayBuffer(),
      catch: opError,
    })
  );
});

export const readSelectors = opInput(
  Schema.mutable(
    Schema.Array(boundedText(FILES_SCRAPE_LIMITS.selectorChars))
  ).check(
    Schema.isNonEmpty(),
    Schema.isMaxLength(FILES_SCRAPE_LIMITS.selectors)
  ),
  "invalid_selectors"
);

const inlineJson = (value: unknown) =>
  JSON.stringify(value).replaceAll("<", "\\u003c");

/**
 * Runs in the page, before its own scripts. A string, since a bundled function
 * carries helpers the page doesn't have.
 */
const readerScript = (selectors: string[]) => `<script>(() => {
  delete window.RTCPeerConnection;
  delete window.webkitRTCPeerConnection;
  const host = parent;
  const page = document;
  const selectors = ${inlineJson(selectors)};
  const limits = ${inlineJson(FILES_SCRAPE_LIMITS)};
  const cut = (text) => text ? text.slice(0, limits.valueChars) : undefined;
  const read = (selector) => {
    try {
      return [...page.querySelectorAll(selector)].slice(0, limits.elements).map((element) => ({
        attributes: element.attributes.length
          ? [...element.attributes].map(({ name, value }) => ({ name, value: cut(value) ?? "" }))
          : undefined,
        html: cut(element.innerHTML.trim()),
        text: cut(element.textContent.trim()),
      }));
    } catch {
      return [];
    }
  };
  page.addEventListener("DOMContentLoaded", () => host.postMessage(JSON.stringify(selectors.map(read)), "*"));
})()</script>`;

const RESULT_ID = "teak-result";

// The page can post anything, so what it says is cut here and decoded there.
const RECEIVER_SCRIPT = `<script>
  addEventListener("message", ({ data }) => {
    const result = document.createElement("pre");
    result.id = "${RESULT_ID}";
    result.hidden = true;
    result.textContent = String(data).slice(0, ${MAX_SCRAPE_CHARS});
    document.body.append(result);
  }, { once: true });
</script>`;

/** The page in a frame that runs scripts and can't navigate or open windows. */
const scrapeDocument = (html: string, selectors: string[]) => {
  const page = `${readerScript(selectors)}${html}`
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;");
  return `<!doctype html>${SCRAPE_POLICY}${RECEIVER_SCRIPT}<body><iframe sandbox="allow-scripts" srcdoc="${page}"></iframe></body>`;
};

const ScrapeAnswer = Schema.fromJsonString(
  Schema.Struct({
    result: Schema.NonEmptyArray(
      Schema.Struct({
        results: Schema.NonEmptyArray(Schema.Struct({ text: Schema.String })),
      })
    ),
  })
);

const value = Schema.String.check(
  Schema.isMaxLength(FILES_SCRAPE_LIMITS.valueChars)
);
const PageResults = Schema.fromJsonString(
  Schema.mutable(
    Schema.Array(
      Schema.mutable(
        Schema.Array(
          Schema.Struct({
            attributes: Schema.optionalKey(
              Schema.mutable(
                Schema.Array(Schema.Struct({ name: Schema.String, value }))
              )
            ),
            html: Schema.optionalKey(value),
            text: Schema.optionalKey(value),
          })
        ).check(Schema.isMaxLength(FILES_SCRAPE_LIMITS.elements))
      )
    )
  )
);
const decodeAnswer = Schema.decodeUnknownEffect(ScrapeAnswer);
const decodeResults = Schema.decodeUnknownEffect(PageResults);

export const scrapeHtml = Effect.fnUntraced(function* (
  browser: QuickActions,
  html: string,
  selectors: string[]
): Effect.fn.Return<FilesScrapeResult, OpFailure | OpInternal> {
  const selector = `#${RESULT_ID}`;
  const response = yield* quickAction(() =>
    browser.quickAction("scrape", {
      ...OFFLINE,
      elements: [{ selector }],
      html: scrapeDocument(html, selectors),
      waitForSelector: { selector, timeout: SCRAPE_TIMEOUT_MS },
    })
  );
  const body = yield* Effect.tryPromise({
    try: () => response.text(),
    catch: opError,
  });
  const results = yield* decodeAnswer(body).pipe(
    Effect.flatMap(({ result: [first] }) =>
      decodeResults(first.results[0].text)
    ),
    Effect.mapError((cause) => new OpInternal({ cause }))
  );
  return {
    selectors: selectors.map((name, index) => ({
      results: results[index] ?? [],
      selector: name,
    })),
  };
});
