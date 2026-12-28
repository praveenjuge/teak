import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { FetcherPageResponse } from "../../fetcher/src/protocol";
import type { FilesScrapeResult } from "../protocol";
import { runOp } from "../test/opsHarness";
import { decodeHtmlParam } from "./browserRender";
import { linkPage } from "./linkPage";

const URL_ = "https://site.example/post";
const SELECTORS = ["meta[property='og:title']", "head > title"];
const HTML = "<html><head><title>Café &amp; co</title></head></html>";

const page = (
  overrides: Partial<FetcherPageResponse> = {}
): FetcherPageResponse => ({
  cacheable: false,
  charset: "windows-1252",
  html: HTML,
  pageUrl: "https://site.example/final",
  selectors: [
    { results: [], selector: SELECTORS[0] as string },
    { results: [{ text: "Café & co" }], selector: SELECTORS[1] as string },
  ],
  ...overrides,
});

const EMPTY_SELECTORS = SELECTORS.map((selector) => ({
  results: [],
  selector,
}));

interface FetcherCall {
  body: Record<string, unknown>;
  instance: string;
  path: string;
}

const fetcherPool = (answer: (call: FetcherCall) => Response) => {
  const calls: FetcherCall[] = [];
  const namespace = {
    get: (instance: string) => ({
      fetch: (request: Request) =>
        Effect.runPromise(
          Effect.gen(function* () {
            const call = {
              body: yield* Effect.promise(() => request.json()),
              instance,
              path: new URL(request.url).pathname,
            };
            calls.push(call);
            return answer(call);
          })
        ),
    }),
    idFromName: (name: string) => name,
  };
  return { calls, namespace: namespace as unknown as DurableObjectNamespace };
};

const fetchPage = (
  answer: (call: FetcherCall) => Response,
  params: Record<string, unknown> = { selectors: SELECTORS, url: URL_ }
) =>
  Effect.gen(function* () {
    const pool = fetcherPool(answer);
    const { body, outcome } = yield* Effect.promise(() =>
      runOp(
        { LINK_FETCHER: pool.namespace, LINK_FETCHER_INSTANCES: "2" },
        "fetch-link-page",
        params
      )
    );
    return { body, calls: pool.calls, outcome };
  });

describe("fetch-link-page op", () => {
  it.live(
    "returns the Container's static scrape, page URL, charset and gzipped HTML",
    () =>
      Effect.gen(function* () {
        const { body } = yield* fetchPage(() => Response.json(page()));
        const { htmlGzipBase64, ...rest } = body.data as Record<
          string,
          unknown
        >;
        expect(rest).toEqual({
          charset: "windows-1252",
          fetched: true,
          pageUrl: "https://site.example/final",
          selectors: page().selectors,
          source: "static",
        });
        expect(yield* decodeHtmlParam(htmlGzipBase64)).toBe(HTML);
      })
  );

  it.live(
    "treats a malformed Container answer as the Container being unavailable",
    () =>
      Effect.gen(function* () {
        const { body } = yield* fetchPage(() =>
          Response.json({ ...page(), pageUrl: "javascript:alert(1)" })
        );
        expect(body.error).toMatchObject({
          code: "RENDERER_UNAVAILABLE",
          retryable: true,
        });
      })
  );
});

describe("Browser Run fallback", () => {
  const env = (answer: () => Response) => ({
    LINK_FETCHER: fetcherPool(answer).namespace,
    LINK_FETCHER_INSTANCES: "1",
  });
  const rendered: FilesScrapeResult = {
    selectors: [
      {
        results: [{ attributes: [{ name: "content", value: "From JS" }] }],
        selector: SELECTORS[0] as string,
      },
      { results: [], selector: SELECTORS[1] as string },
    ],
  };

  it.live("renders the same HTML when the static scrape matched nothing", () =>
    Effect.gen(function* () {
      const scrapes: { html: string; selectors: string[] }[] = [];
      const result = yield* linkPage(
        env(() => Response.json(page({ selectors: EMPTY_SELECTORS }))),
        { selectors: SELECTORS, url: URL_ },
        {
          scrape: (html, selectors) => {
            scrapes.push({ html, selectors });
            return Effect.succeed(rendered);
          },
        }
      );
      expect(scrapes).toEqual([{ html: HTML, selectors: SELECTORS }]);
      expect(result).toMatchObject({
        fetched: true,
        selectors: rendered.selectors,
        source: "browser",
      });
    })
  );
});

describe("link page cache", () => {
  class MemoryKv {
    readonly values = new Map<string, string>();
    readonly puts: { key: string; options: unknown }[] = [];

    get(key: string, type?: "json") {
      const value = this.values.get(key) ?? null;
      return Promise.resolve(
        value !== null && type === "json" ? JSON.parse(value) : value
      );
    }

    put(key: string, value: string, options?: unknown) {
      this.puts.push({ key, options });
      this.values.set(key, value);
      return Promise.resolve();
    }
  }

  const setup = (answer: () => Response) => {
    const kv = new MemoryKv();
    const pool = fetcherPool(answer);
    const env = {
      LINK_FETCHER: pool.namespace,
      LINK_FETCHER_INSTANCES: "1",
      LINK_PAGE_CACHE: kv as unknown as KVNamespace,
    };
    return { calls: pool.calls, env, kv };
  };

  it.live("fetches a page once and serves it from the cache for a day", () =>
    Effect.gen(function* () {
      const { calls, env, kv } = setup(() =>
        Response.json(page({ cacheable: true }))
      );
      const params = { selectors: SELECTORS, url: URL_ };

      const first = yield* linkPage(env, params);
      const second = yield* linkPage(env, params);

      expect(calls).toHaveLength(1);
      expect(second).toEqual(first);
      expect(
        yield* decodeHtmlParam(
          (second as { htmlGzipBase64: string }).htmlGzipBase64
        )
      ).toBe(HTML);
      expect(kv.puts).toEqual([
        {
          key: expect.stringMatching(/^link-page:v1:[0-9a-f]{64}$/),
          options: { expirationTtl: 24 * 60 * 60 },
        },
      ]);
    })
  );

  it.live("a fresh fetch skips the kept page and keeps the new one", () =>
    Effect.gen(function* () {
      let title = "Before";
      const { calls, env } = setup(() =>
        Response.json(
          page({
            cacheable: true,
            selectors: [
              { results: [], selector: SELECTORS[0] as string },
              { results: [{ text: title }], selector: SELECTORS[1] as string },
            ],
          })
        )
      );
      const params = { selectors: SELECTORS, url: URL_ };
      const titleOf = (result: Effect.Success<ReturnType<typeof linkPage>>) =>
        result.fetched ? result.selectors[1]?.results[0]?.text : undefined;

      yield* linkPage(env, params);
      title = "After";
      expect(titleOf(yield* linkPage(env, params))).toBe("Before");
      expect(titleOf(yield* linkPage(env, { ...params, fresh: true }))).toBe(
        "After"
      );
      expect(calls).toHaveLength(2);
      expect(calls[1]?.body).toEqual({ selectors: SELECTORS, url: URL_ });
      expect(titleOf(yield* linkPage(env, params))).toBe("After");
      expect(calls).toHaveLength(2);
    })
  );

  it.live("never keeps a page marked no-store or private", () =>
    Effect.gen(function* () {
      const { calls, env, kv } = setup(() =>
        Response.json(page({ cacheable: false }))
      );
      yield* linkPage(env, { selectors: SELECTORS, url: URL_ });
      yield* linkPage(env, { selectors: SELECTORS, url: URL_ });
      expect(calls).toHaveLength(2);
      expect(kv.puts).toEqual([]);
    })
  );
});
