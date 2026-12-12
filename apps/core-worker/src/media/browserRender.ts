import type { Page } from "@cloudflare/puppeteer";
import { type Cause, Effect } from "effect";
import { InvalidOpInput, OpFailure } from "../opFailure";
import {
  FILES_SCRAPE_LIMITS,
  FILES_SCREENSHOT_SIZE,
  type FilesScrapeResult,
  SCREENSHOT_CLEANUP_CSS,
} from "../protocol";
import type { AcquireBrowser } from "./browserSessions";

export const MAX_RENDER_HTML_BYTES = 2 * 1024 * 1024;
const PAGE_TIMEOUT_MS = 30_000;

const withPage = <T>(
  acquire: AcquireBrowser,
  viewport: { height: number; width: number },
  run: (page: Page) => Effect.Effect<T, Cause.UnknownError>
): Promise<T> =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { browser } = yield* Effect.acquireRelease(
          Effect.tryPromise(acquire),
          (lease) =>
            Effect.tryPromise(() => lease.release()).pipe(Effect.ignore)
        );
        const context = yield* Effect.acquireRelease(
          Effect.tryPromise(() => browser.createBrowserContext()),
          (context) =>
            Effect.tryPromise(() => context.close()).pipe(Effect.ignore)
        );
        const page = yield* Effect.tryPromise(() => context.newPage());
        page.setDefaultTimeout(PAGE_TIMEOUT_MS);
        yield* Effect.tryPromise(() => page.setRequestInterception(true));
        page.on("request", (request) => {
          request.abort().catch(() => undefined);
        });
        yield* Effect.tryPromise(() =>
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
        // The script above only applies to new documents, and setContent writes
        // into the current one; WebSockets also bypass request interception.
        yield* Effect.tryPromise(() => page.goto("about:blank"));
        yield* Effect.tryPromise(() => page.setViewport(viewport));
        return yield* run(page);
      })
    ).pipe(Effect.mapError((error) => error.cause))
  );

export const decodeHtmlParam = (value: unknown): Promise<string> =>
  Effect.runPromise(
    Effect.gen(function* () {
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
    })
  );

export const captureHtmlScreenshot = (
  acquire: AcquireBrowser,
  html: string
): Promise<Uint8Array> =>
  withPage(acquire, FILES_SCREENSHOT_SIZE, (page) =>
    Effect.gen(function* () {
      yield* Effect.tryPromise(() =>
        page.setContent(html, {
          timeout: PAGE_TIMEOUT_MS,
          waitUntil: "domcontentloaded",
        })
      );
      // Tidying is best effort: a page's Content-Security-Policy can refuse the
      // style tag, and the screenshot is still worth taking without it.
      yield* Effect.tryPromise(() =>
        page.addStyleTag({ content: SCREENSHOT_CLEANUP_CSS })
      ).pipe(Effect.ignore);
      return new Uint8Array(
        yield* Effect.tryPromise(() =>
          page.screenshot({ quality: 80, type: "jpeg" })
        )
      );
    })
  );

export const validScrapeSelectors = (value: unknown): string[] => {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > FILES_SCRAPE_LIMITS.selectors ||
    value.some(
      (selector) =>
        typeof selector !== "string" ||
        !selector ||
        selector.length > FILES_SCRAPE_LIMITS.selectorChars
    )
  ) {
    throw new InvalidOpInput("invalid_selectors");
  }
  return value as string[];
};

export const scrapeHtml = (
  acquire: AcquireBrowser,
  html: string,
  selectors: string[]
): Promise<FilesScrapeResult> =>
  withPage(acquire, FILES_SCREENSHOT_SIZE, (page) =>
    Effect.gen(function* () {
      yield* Effect.tryPromise(() =>
        page.setContent(html, {
          timeout: 20_000,
          waitUntil: "domcontentloaded",
        })
      );
      const results: FilesScrapeResult["selectors"] = [];
      for (const selector of selectors) {
        const matches = yield* Effect.tryPromise(() =>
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
