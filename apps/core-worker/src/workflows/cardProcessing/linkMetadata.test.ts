import { describe, expect, test } from "bun:test";
import { buildSelectorResultsFromHtml, sha256Hex } from "@teak/files-protocol";
import { createFetcherHandler } from "../../../fetcher/src/handler";
import { buildDebugRaw } from "../../linkPreview/parsing";
import { SCRAPE_ELEMENTS } from "../../linkPreview/selectors";
import { createContainerPinnedFetch } from "../../media/pinnedHop";
import type { FilesOp } from "../../opSpecs";
import {
  CARD_ID,
  createCardGateway,
  createContainerNetwork,
  createFakeOps,
  createMemoryBucket,
  type FakeCard,
  makeCard,
  type OpAnswer,
  testDeps,
  testEnv,
  testJob,
  USER_ID,
} from "../../test/cardProcessingKit";
import type { WrapGateway } from "../../test/fakeRun";
import type { OpCaller } from "../deps";
import { callFilesOp } from "../filesOps";
import type { BackgroundEnv } from "../runtime";
import {
  fetchLinkMetadata,
  parseLinkMetadataRetryableError,
  retryLinkPreviewImage,
} from "./linkMetadata";
import { rawMetadataKey } from "./rawMetadata";

const PUBLIC = "93.184.216.34";
const URL_ = "https://example.com/article";

const gzipBase64 = async (text: string) => {
  const bytes = new Uint8Array(
    await new Response(
      new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))
    ).arrayBuffer()
  );
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
};

const page = async (html: string, pageUrl = URL_): Promise<OpAnswer> => ({
  data: {
    charset: "utf-8",
    fetched: true,
    htmlGzipBase64: await gzipBase64(html),
    pageUrl,
    selectors: buildSelectorResultsFromHtml(html, SCRAPE_ELEMENTS),
    source: "static",
  },
});

const ARTICLE = `<html><head>
  <title>Fallback</title>
  <meta property="og:title" content="A good article">
  <meta property="og:description" content="About good things">
  <meta property="og:image" content="https://cdn.example/cover.jpg">
</head></html>`;

const linkCard = (url = URL_, fields: Partial<FakeCard> = {}) =>
  makeCard({
    content: url,
    metadataStatus: "pending",
    processingStatus: { classify: { status: "completed" } },
    type: "link",
    url,
    ...fields,
  });

const setup = (
  card: FakeCard | null,
  answers: Partial<
    Record<FilesOp, OpAnswer | ((params: Record<string, unknown>) => OpAnswer)>
  > = {},
  options: {
    addresses?: string[];
    bucket?: R2Bucket;
    env?: Partial<BackgroundEnv>;
    handlers?: Parameters<typeof createCardGateway>[1];
    wrapGateway?: WrapGateway;
    resolveDns?: (hostname: string) => Promise<string[]>;
    route?: (url: string) => Response | undefined;
  } = {}
) => {
  const gateway = createCardGateway(card, options.handlers);
  const fakes = createFakeOps(answers);
  const network = createContainerNetwork(options.route ?? (() => undefined));
  const memory = createMemoryBucket();
  const env = testEnv({
    ...network.env,
    BUCKET: options.bucket ?? memory.bucket,
    ...options.env,
  });
  const job = testJob(
    env,
    testDeps(
      env,
      options.wrapGateway
        ? { call: options.wrapGateway(gateway.binding.call) }
        : gateway.binding,
      fakes.ops,
      {
        pinnedFetch: createContainerPinnedFetch(env),
        resolveDns:
          options.resolveDns ??
          (() => Promise.resolve(options.addresses ?? [PUBLIC])),
      }
    )
  );
  const saved = () =>
    gateway.callsTo("linkMetadata:updateCardMetadata").at(-1)?.args as
      | {
          linkPreview: Record<string, any>;
          status: string;
        }
      | undefined;
  return {
    gateway,
    fakes,
    fetch: () => fetchLinkMetadata(job),
    network,
    objects: memory.objects,
    retryImage: () => retryLinkPreviewImage(job),
    saved,
  };
};

describe("link metadata", () => {
  test("stores the preview the page states", async () => {
    const { fetch, saved } = setup(linkCard(), {
      "fetch-link-page": await page(ARTICLE),
      "store-remote-asset": {
        data: {
          contentType: "image/jpeg",
          height: 630,
          size: 10,
          stored: true,
          width: 1200,
        },
      },
    });

    expect(await fetch()).toEqual({ status: "success" });
    expect(saved()?.status).toBe("completed");
    expect(saved()?.linkPreview).toMatchObject({
      description: "About good things",
      imageHeight: 630,
      imageUrl: "https://cdn.example/cover.jpg",
      imageWidth: 1200,
      status: "success",
      title: "A good article",
    });
  });

  test("resolves the page's relative links against where a redirect landed", async () => {
    const landed = "https://blog.example.org/posts/hello";
    const { fakes, fetch, saved } = setup(linkCard("https://bit.ly/abc"), {
      "fetch-link-page": await page(
        `<html><head>
          <title>Hello</title>
          <meta property="og:image" content="cover.jpg">
          <link rel="icon" href="/favicon.ico">
        </head></html>`,
        landed
      ),
      "store-remote-asset": { data: { stored: false } },
    });

    expect(await fetch()).toEqual({ status: "success" });
    expect(saved()?.linkPreview).toMatchObject({
      faviconUrl: "https://blog.example.org/favicon.ico",
      finalUrl: landed,
      imageUrl: "https://blog.example.org/posts/cover.jpg",
      url: "https://bit.ly/abc",
    });
    expect(
      fakes.calls.find((call) => call.op === "store-remote-asset")?.params.url
    ).toBe("https://blog.example.org/posts/cover.jpg");
  });

  test("registers the preview image's owner before storing it", async () => {
    const { gateway, fakes, fetch, saved } = setup(linkCard(), {
      "fetch-link-page": await page(ARTICLE),
      "store-remote-asset": {
        data: { contentType: "image/jpeg", height: 1, stored: true, width: 1 },
      },
    });
    await fetch();
    const store = fakes.calls.find((call) => call.op === "store-remote-asset");
    const key = store?.params.destinationKey as string;
    expect(key).toContain(`/cards/${CARD_ID}/link-preview-image/`);
    expect(store?.params).toMatchObject({
      kind: "image",
      pageUrl: URL_,
      url: "https://cdn.example/cover.jpg",
    });
    expect(
      gateway.callsTo("storage/ownership:registerObject")[0]?.args
    ).toEqual({ key, userId: USER_ID });
    expect(saved()?.linkPreview.imageStorageKey).toBe(key);
  });

  test("a backend outage while saving retries instead of saving a failed preview", async () => {
    let refusals = 1;
    const { gateway, fetch } = setup(
      linkCard(),
      {
        "fetch-link-page": await page(ARTICLE),
        "store-remote-asset": { data: { reason: "too_large", stored: false } },
      },
      {
        wrapGateway: (call) => async (vault, payload) => {
          const { name } = payload as { name?: string };
          if (name === "linkMetadata:updateCardMetadata" && refusals > 0) {
            refusals -= 1;
            throw new Error("the backend unavailable");
          }
          return await call(vault, payload);
        },
      }
    );

    await expect(fetch()).rejects.toThrow("workflow_rpc_unavailable");
    expect(gateway.callsTo("linkMetadata:updateCardMetadata")).toHaveLength(0);
  });

  describe("raw scrape", () => {
    const LONG_PAGE = `<html><head>
      <meta property="og:title" content="A long read">
      <meta property="og:description" content="${"word ".repeat(400)}">
    </head></html>`;
    const scrapeOf = (html: string) =>
      buildDebugRaw(buildSelectorResultsFromHtml(html, SCRAPE_ELEMENTS));

    test("archives a large scrape in R2 and sends the backend only its reference", async () => {
      const { gateway, fetch, objects, saved } = setup(linkCard(), {
        "fetch-link-page": await page(LONG_PAGE),
      });

      expect(await fetch()).toEqual({ status: "success" });

      expect(objects.size).toBe(1);
      const [[key, json]] = [...objects];
      expect(JSON.parse(json)).toEqual(scrapeOf(LONG_PAGE));
      const digest = await sha256Hex(json);
      expect(key).toBe(
        rawMetadataKey(
          "",
          { _id: CARD_ID, userId: USER_ID },
          "linkPreview",
          digest
        )
      );
      expect(key).toContain(`/cards/${CARD_ID}/raw-linkPreview/${digest}.json`);
      expect(saved()?.status).toBe("completed");
      expect(saved()?.linkPreview).toMatchObject({
        rawSha256: digest,
        rawStorageKey: key,
        title: "A long read",
      });
      expect(saved()?.linkPreview).not.toHaveProperty("raw");
      const [registration] = gateway.callsTo(
        "storage/ownership:registerObject"
      );
      expect(registration).toMatchObject({
        args: { key, userId: USER_ID },
        guard: { cardId: CARD_ID, rev: 1 },
      });
    });

    test("a run an edit replaced writes neither the archive nor the preview", async () => {
      const { gateway, fetch, objects } = setup(
        linkCard(URL_, { processingRev: 2 }),
        { "fetch-link-page": await page(LONG_PAGE) }
      );

      await expect(fetch()).rejects.toThrow("stale_processing_revision");
      expect(objects.size).toBe(0);
      expect(gateway.callsTo("linkMetadata:updateCardMetadata")).toEqual([]);
    });
  });

  describe("cards it cannot fetch for", () => {
    test("stores a paused preview while link fetching is paused", async () => {
      const { fakes, fetch, saved } = setup(
        linkCard(),
        {},
        { env: { LINK_FETCH_PAUSED: "true" } }
      );
      expect(await fetch()).toEqual({
        errorType: "fetching_paused",
        status: "failed",
      });
      expect(fakes.calls).toEqual([]);
      expect(saved()?.status).toBe("failed");
    });

    test("refuses a host that resolves to a private address", async () => {
      const { fakes, fetch, saved } = setup(
        linkCard(),
        {},
        { addresses: ["10.0.0.4"] }
      );
      expect(await fetch()).toEqual({
        errorType: "blocked_url",
        status: "failed",
      });
      expect(fakes.calls).toEqual([]);
      expect(saved()?.linkPreview.error.type).toBe("blocked_url");
    });

    test.each([
      [
        "the resolver is down",
        () => Promise.reject(new Error("doh_unavailable")),
      ],
      ["the name has no addresses", () => Promise.resolve([] as string[])],
    ])(
      "retries rather than blocks a link when %s",
      async (_label, resolveDns) => {
        const { fakes, fetch, saved } = setup(linkCard(), {}, { resolveDns });
        const error = await fetch().then(
          () => null,
          (reason: unknown) => reason
        );
        expect(parseLinkMetadataRetryableError(error)).toMatchObject({
          normalizedUrl: URL_,
          type: "network_error",
        });
        expect(fakes.calls).toEqual([]);
        expect(saved()).toBeUndefined();
      }
    );

    test("refuses a page whose redirect reached a disallowed destination", async () => {
      const { fetch } = setup(linkCard(), {
        "fetch-link-page": { data: { fetched: false, reason: "blocked_url" } },
      });
      expect(await fetch()).toEqual({
        errorType: "blocked_url",
        status: "failed",
      });
    });
  });

  describe("pages that fail", () => {
    test.each([404])(
      "stores a failed preview for HTTP %d, without retrying",
      async (status) => {
        const { fetch, saved } = setup(linkCard(), {
          "fetch-link-page": {
            data: { fetched: false, reason: "http_error", status },
          },
        });
        expect(await fetch()).toEqual({
          errorType: "http_error",
          status: "failed",
        });
        expect(saved()?.linkPreview.error).toMatchObject({
          details: { status },
          message: `HTTP ${status}`,
        });
      }
    );

    test.each([
      ["a 429", { reason: "http_error", status: 429 }, /"type":"rate_limit"/],
      ["a failed connection", { reason: "fetch_failed" }, /fetch_failed/],
    ])("retries %s", async (_name, data, message) => {
      const { gateway, fetch } = setup(linkCard(), {
        "fetch-link-page": { data: { fetched: false, ...data } },
      });
      await expect(fetch()).rejects.toThrow(message);
      expect(gateway.callsTo("linkMetadata:updateCardMetadata")).toEqual([]);
    });
  });

  describe("social posts", () => {
    const MASTODON_URL = "https://mastodon.social/@Gargron/109311046116149744";

    test("never asks a social API on a private address", async () => {
      const { fakes, fetch, network } = setup(
        linkCard(MASTODON_URL),
        {},
        { addresses: ["127.0.0.1"] }
      );
      expect(await fetch()).toEqual({
        errorType: "blocked_url",
        status: "failed",
      });
      expect(network.requests).toEqual([]);
      expect(fakes.calls).toEqual([]);
    });
  });
});

describe("link page cache on refresh", () => {
  const titled = (title: string) =>
    `<html><head><meta property="og:title" content="${title}"></head></html>`;

  const setupCached = () => {
    const site = { html: titled("Before the edit") };
    const requests: string[] = [];
    const handle = createFetcherHandler({
      pinnedFetch: (url) => {
        requests.push(url);
        return Promise.resolve(
          url === URL_
            ? new Response(site.html, {
                headers: { "content-type": "text/html; charset=utf-8" },
              })
            : new Response("Not found", { status: 404 })
        );
      },
      resolveDns: () => Promise.resolve([PUBLIC]),
    });
    const network = {
      env: {
        LINK_FETCHER: {
          get: () => ({ fetch: (request: Request) => handle(request) }),
          idFromName: (name: string) => name,
        } as unknown as DurableObjectNamespace,
        LINK_FETCHER_INSTANCES: "1",
      },
      requests,
    };
    const kv = new Map<string, string>();
    const env = testEnv({
      ...network.env,
      LINK_PAGE_CACHE: {
        get: (key: string, type?: "json") => {
          const value = kv.get(key) ?? null;
          return Promise.resolve(
            value !== null && type === "json" ? JSON.parse(value) : value
          );
        },
        put: (key: string, value: string) => {
          kv.set(key, value);
          return Promise.resolve();
        },
      } as unknown as KVNamespace,
    });
    const fakes = createFakeOps({});
    const ops: OpCaller = (spec) =>
      spec.op === ("fetch-link-page" satisfies FilesOp)
        ? callFilesOp(env, spec)
        : fakes.ops(spec);
    const process = async (refresh: boolean) => {
      const card = linkCard();
      const gateway = createCardGateway(card);
      const deps = testDeps(env, gateway.binding, ops, {
        pinnedFetch: createContainerPinnedFetch(env),
        resolveDns: () => Promise.resolve([PUBLIC]),
      });
      const job = {
        ...testJob(env, deps),
        ...(refresh ? { refresh: true } : {}),
      };
      expect(await fetchLinkMetadata(job)).toEqual({ status: "success" });
      const saved = gateway.callsTo("linkMetadata:updateCardMetadata").at(-1)
        ?.args as { linkPreview: { title?: string } };
      return saved.linkPreview.title;
    };
    return { network, process, site };
  };

  test("a refresh reads the page as it is now and keeps that copy", async () => {
    const { network, process, site } = setupCached();
    expect(await process(false)).toBe("Before the edit");

    site.html = titled("After the edit");
    expect(await process(false)).toBe("Before the edit");
    expect(network.requests).toHaveLength(1);

    expect(await process(true)).toBe("After the edit");
    expect(network.requests).toHaveLength(2);
    expect(await process(false)).toBe("After the edit");
    expect(network.requests).toHaveLength(2);
  });
});
