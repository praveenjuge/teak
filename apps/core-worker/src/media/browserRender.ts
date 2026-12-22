import type { Page } from "@cloudflare/puppeteer";
import { Effect, Schema } from "effect";
import {
  InvalidOpInput,
  OpFailure,
  type OpInternal,
  opError,
} from "../opFailure";
import { boundedText, opInput } from "../opParams";
import {
  FILES_SCRAPE_LIMITS,
  FILES_SCREENSHOT_SIZE,
  type FilesScrapeResult,
  SCREENSHOT_CLEANUP_CSS,
} from "../protocol";
import type { AcquireBrowser } from "./browserSessions";

export const MAX_RENDER_HTML_BYTES = 2 * 1024 * 1024;
const PAGE_TIMEOUT_MS = 30_000;

const pageStep = <A>(
  run: () => Promise<A>
): Effect.Effect<A, OpFailure | OpInternal> =>
  Effect.tryPromise({ try: run, catch: opError });

const withPage = <T>(
  acquire: AcquireBrowser,
  viewport: { height: number; width: number },
  run: (page: Page) => Effect.Effect<T, OpFailure | OpInternal>
): Effect.Effect<T, OpFailure | OpInternal> =>
  Effect.gen(function* () {
    const { browser } = yield* Effect.acquireRelease(
      acquire,
      (lease) => lease.release
    );
    const context = yield* Effect.acquireRelease(
      pageStep(() => browser.createBrowserContext()),
      (context) => pageStep(() => context.close()).pipe(Effect.ignore)
    );
    const page = yield* pageStep(() => context.newPage());
    page.setDefaultTimeout(PAGE_TIMEOUT_MS);
    yield* pageStep(() => page.setRequestInterception(true));
    page.on("request", (request) => {
      request.abort().catch(() => undefined);
    });
    yield* pageStep(() =>
      page.evaluateOnNewDocument(() => {
        const blocked = () => {
          throw new Error("Network access is disabled");
        };
        const scope = globalThis as unknown as { navigator?: object };
        Object.defineProperty(scope, "WebSocket", { value: blocked });
        Object.defineProperty(scope, "EventSource", { value: blocked });
        if (scope.navigator) {
          Object.defineProperty(scope.navigator, "sendBeacon", {
            value: () => false,
          });
        }
      })
    );
    yield* pageStep(() => page.goto("about:blank"));
    yield* pageStep(() => page.setViewport(viewport));
    return yield* run(page);
  }).pipe(Effect.scoped);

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
    if (total > MAX_RENDER_HTML_BYTES) {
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

export const captureHtmlScreenshot = (
  acquire: AcquireBrowser,
  html: string
): Effect.Effect<Uint8Array, OpFailure | OpInternal> =>
  withPage(acquire, FILES_SCREENSHOT_SIZE, (page) =>
    Effect.gen(function* () {
      yield* pageStep(() =>
        page.setContent(html, {
          timeout: PAGE_TIMEOUT_MS,
          waitUntil: "domcontentloaded",
        })
      );
      // Tidying is best effort: a page's Content-Security-Policy can refuse the
      // style tag, and the screenshot is still worth taking without it.
      yield* pageStep(() =>
        page.addStyleTag({ content: SCREENSHOT_CLEANUP_CSS })
      ).pipe(Effect.ignore);
      return new Uint8Array(
        yield* pageStep(() => page.screenshot({ quality: 80, type: "jpeg" }))
      );
    })
  );

export const readSelectors = opInput(
  Schema.mutable(
    Schema.Array(boundedText(FILES_SCRAPE_LIMITS.selectorChars))
  ).check(
    Schema.isNonEmpty(),
    Schema.isMaxLength(FILES_SCRAPE_LIMITS.selectors)
  ),
  "invalid_selectors"
);

export const scrapeHtml = (
  acquire: AcquireBrowser,
  html: string,
  selectors: string[]
): Effect.Effect<FilesScrapeResult, OpFailure | OpInternal> =>
  withPage(acquire, FILES_SCREENSHOT_SIZE, (page) =>
    Effect.gen(function* () {
      yield* pageStep(() =>
        page.setContent(html, {
          timeout: 20_000,
          waitUntil: "domcontentloaded",
        })
      );
      const results: FilesScrapeResult["selectors"] = [];
      for (const selector of selectors) {
        const matches = yield* pageStep(() =>
          page.$$eval(
            selector,
            (elements, limits) =>
              elements.slice(0, limits.elements).map((node) => {
                const element = node as unknown as {
                  attributes: ArrayLike<{ name: string; value: string }>;
                  innerHTML: string;
                  textContent: string | null;
                };
                const text = element.textContent?.trim() || undefined;
                const html = element.innerHTML.trim() || undefined;
                const attributes = Array.from(element.attributes).map(
                  (attribute) => ({
                    name: attribute.name,
                    value: attribute.value.slice(0, limits.valueChars),
                  })
                );
                return {
                  attributes: attributes.length ? attributes : undefined,
                  html: html?.slice(0, limits.valueChars),
                  text: text?.slice(0, limits.valueChars),
                };
              }),
            FILES_SCRAPE_LIMITS
          )
        ).pipe(Effect.catch(() => Effect.succeed([])));
        results.push({ results: matches, selector });
      }
      return { selectors: results };
    })
  );
