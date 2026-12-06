import { describe, expect, test } from "bun:test";
import type { FilesScrapeResult } from "@teak/files-protocol";
import type { FetcherPageResponse } from "../../fetcher/src/protocol";
import { runOp } from "../test/opsHarness";
import { decodeHtmlParam } from "./browserRender";
import { fetchLinkPage } from "./linkPage";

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
      fetch: async (request: Request) => {
        const call = {
          body: await request.json(),
          instance,
          path: new URL(request.url).pathname,
        };
        calls.push(call);
        return answer(call);
      },
    }),
    idFromName: (name: string) => name,
  };
  return { calls, namespace: namespace as unknown as DurableObjectNamespace };
};

const fetchPage = async (
  answer: (call: FetcherCall) => Response,
  params: Record<string, unknown> = { selectors: SELECTORS, url: URL_ }
) => {
  const pool = fetcherPool(answer);
  const { body, outcome } = await runOp(
    { LINK_FETCHER: pool.namespace, LINK_FETCHER_INSTANCES: "2" },
    "fetch-link-page",
    params
  );
  return { body, calls: pool.calls, outcome };
};

describe("fetch-link-page op", () => {
  test("returns the Container's static scrape, page URL, charset and gzipped HTML", async () => {
    const { body } = await fetchPage(() => Response.json(page()));
    const { htmlGzipBase64, ...rest } = body.data as Record<string, unknown>;
    expect(rest).toEqual({
      charset: "windows-1252",
      fetched: true,
      pageUrl: "https://site.example/final",
      selectors: page().selectors,
      source: "static",
    });
    expect(await decodeHtmlParam(htmlGzipBase64)).toBe(HTML);
  });

  test("treats a malformed Container answer as the Container being unavailable", async () => {
    const { body } = await fetchPage(() =>
      Response.json({ ...page(), pageUrl: "javascript:alert(1)" })
    );
    expect(body.error).toMatchObject({
      code: "RENDERER_UNAVAILABLE",
      retryable: true,
    });
  });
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

  test("renders the same HTML when the static scrape matched nothing", async () => {
    const scrapes: { html: string; selectors: string[] }[] = [];
    const result = await fetchLinkPage(
      env(() => Response.json(page({ selectors: EMPTY_SELECTORS }))),
      { selectors: SELECTORS, url: URL_ },
      {
        scrape: (html, selectors) => {
          scrapes.push({ html, selectors });
          return Promise.resolve(rendered);
        },
      }
    );
    expect(scrapes).toEqual([{ html: HTML, selectors: SELECTORS }]);
    expect(result).toMatchObject({
      fetched: true,
      selectors: rendered.selectors,
      source: "browser",
    });
  });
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

  test("fetches a page once and serves it from the cache for a day", async () => {
    const { calls, env, kv } = setup(() =>
      Response.json(page({ cacheable: true }))
    );
    const params = { selectors: SELECTORS, url: URL_ };

    const first = await fetchLinkPage(env, params);
    const second = await fetchLinkPage(env, params);

    expect(calls).toHaveLength(1);
    expect(second).toEqual(first);
    expect(
      await decodeHtmlParam(
        (second as { htmlGzipBase64: string }).htmlGzipBase64
      )
    ).toBe(HTML);
    expect(kv.puts).toEqual([
      {
        key: expect.stringMatching(/^link-page:v1:[0-9a-f]{64}$/),
        options: { expirationTtl: 24 * 60 * 60 },
      },
    ]);
  });

  test("a fresh fetch skips the kept page and keeps the new one", async () => {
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
    const titleOf = (result: Awaited<ReturnType<typeof fetchLinkPage>>) =>
      result.fetched ? result.selectors[1]?.results[0]?.text : undefined;

    await fetchLinkPage(env, params);
    title = "After";
    expect(titleOf(await fetchLinkPage(env, params))).toBe("Before");
    expect(titleOf(await fetchLinkPage(env, { ...params, fresh: true }))).toBe(
      "After"
    );
    expect(calls).toHaveLength(2);
    expect(calls[1]?.body).toEqual({ selectors: SELECTORS, url: URL_ });
    expect(titleOf(await fetchLinkPage(env, params))).toBe("After");
    expect(calls).toHaveLength(2);
  });

  test("never keeps a page marked no-store or private", async () => {
    const { calls, env, kv } = setup(() =>
      Response.json(page({ cacheable: false }))
    );
    await fetchLinkPage(env, { selectors: SELECTORS, url: URL_ });
    await fetchLinkPage(env, { selectors: SELECTORS, url: URL_ });
    expect(calls).toHaveLength(2);
    expect(kv.puts).toEqual([]);
  });
});
