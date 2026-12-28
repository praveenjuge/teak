import { test } from "bun:test";
import { sha256Hex } from "@teak/shared/files/hash";
import { describe, expect, it, runTest } from "@teak/shared/testing/effectTest";
import { Effect, Result } from "effect";
import { makeFetcher } from "../../../fetcher/src/handler";
import { buildDebugRaw } from "../../linkPreview/parsing";
import { SCRAPE_ELEMENTS } from "../../linkPreview/selectors";
import { createContainerPinnedFetch } from "../../media/pinnedHop";
import type { FilesOp } from "../../ops/ops";
import { buildSelectorResultsFromHtml } from "../../protocol";
import {
  CARD_ID,
  createCardVault,
  createContainerNetwork,
  createFakeOps,
  createMemoryBucket,
  type FakeCard,
  makeCard,
  type OpAnswer,
  runStep,
  testDeps,
  testEnv,
  testJob,
  USER_ID,
} from "../../test/cardProcessingKit";
import type { WrapVault } from "../../test/fakeRun";
import { type FilesOpRunner, filesOp } from "../filesOps";
import type { BackgroundEnv } from "../runtime";
import {
  fetchLinkMetadata,
  parseLinkMetadataRetryableError,
  retryLinkPreviewImage,
} from "./linkMetadata";
import { rawMetadataKey } from "./rawMetadata";

const PUBLIC = "93.184.216.34";
const URL_ = "https://example.com/article";

const gzipBase64 = (text: string) =>
  Effect.gen(function* () {
    const bytes = new Uint8Array(
      yield* Effect.promise(() =>
        new Response(
          new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))
        ).arrayBuffer()
      )
    );
    let binary = "";
    for (const byte of bytes) {
      binary += String.fromCharCode(byte);
    }
    return btoa(binary);
  });

const page = (html: string, pageUrl = URL_) =>
  Effect.gen(function* () {
    return {
      data: {
        charset: "utf-8",
        fetched: true,
        htmlGzipBase64: yield* gzipBase64(html),
        pageUrl,
        selectors: buildSelectorResultsFromHtml(html, SCRAPE_ELEMENTS),
        source: "static",
      },
    };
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
    handlers?: Parameters<typeof createCardVault>[1];
    wrapVault?: WrapVault;
    resolveDns?: (hostname: string) => Promise<string[]>;
    route?: (url: string) => Response | undefined;
  } = {}
) => {
  const backend = createCardVault(card, options.handlers);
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
      options.wrapVault ? options.wrapVault(backend.binding) : backend.binding,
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
    backend.callsTo("updateCardMetadata").at(-1)?.args as
      | {
          linkPreview: Record<string, any>;
          status: string;
        }
      | undefined;
  return {
    backend,
    fakes,
    fetch: () => runStep(fetchLinkMetadata(job)),
    network,
    objects: memory.objects,
    retryImage: () => runStep(retryLinkPreviewImage(job)),
    saved,
  };
};

describe("link metadata", () => {
  it.live("stores the preview the page states", () =>
    Effect.gen(function* () {
      const { fetch, saved } = setup(linkCard(), {
        "fetch-link-page": yield* page(ARTICLE),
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

      expect(yield* Effect.promise(() => fetch())).toEqual({
        status: "success",
      });
      expect(saved()?.status).toBe("completed");
      expect(saved()?.linkPreview).toMatchObject({
        description: "About good things",
        imageHeight: 630,
        imageUrl: "https://cdn.example/cover.jpg",
        imageWidth: 1200,
        status: "success",
        title: "A good article",
      });
    })
  );

  it.live(
    "resolves the page's relative links against where a redirect landed",
    () =>
      Effect.gen(function* () {
        const landed = "https://blog.example.org/posts/hello";
        const { fakes, fetch, saved } = setup(linkCard("https://bit.ly/abc"), {
          "fetch-link-page": yield* page(
            `<html><head>
          <title>Hello</title>
          <meta property="og:image" content="cover.jpg">
          <link rel="icon" href="/favicon.ico">
        </head></html>`,
            landed
          ),
          "store-remote-asset": { data: { stored: false } },
        });

        expect(yield* Effect.promise(() => fetch())).toEqual({
          status: "success",
        });
        expect(saved()?.linkPreview).toMatchObject({
          faviconUrl: "https://blog.example.org/favicon.ico",
          finalUrl: landed,
          imageUrl: "https://blog.example.org/posts/cover.jpg",
          url: "https://bit.ly/abc",
        });
        expect(
          fakes.calls.find((call) => call.op === "store-remote-asset")?.params
            .url
        ).toBe("https://blog.example.org/posts/cover.jpg");
      })
  );

  it.live("registers the preview image's owner before storing it", () =>
    Effect.gen(function* () {
      const { backend, fakes, fetch, saved } = setup(linkCard(), {
        "fetch-link-page": yield* page(ARTICLE),
        "store-remote-asset": {
          data: {
            contentType: "image/jpeg",
            height: 1,
            stored: true,
            width: 1,
          },
        },
      });
      yield* Effect.promise(() => fetch());
      const store = fakes.calls.find(
        (call) => call.op === "store-remote-asset"
      );
      const key = store?.params.destinationKey as string;
      expect(key).toContain(`/cards/${CARD_ID}/link-preview-image/`);
      expect(store?.params).toMatchObject({
        kind: "image",
        pageUrl: URL_,
        url: "https://cdn.example/cover.jpg",
      });
      expect(backend.callsTo("registerObject")[0]?.args).toEqual({
        key,
        userId: USER_ID,
      });
      expect(saved()?.linkPreview.imageStorageKey).toBe(key);
    })
  );

  it.live(
    "a backend outage while saving retries instead of saving a failed preview",
    () =>
      Effect.gen(function* () {
        let refusals = 1;
        const { backend, fetch } = setup(
          linkCard(),
          {
            "fetch-link-page": yield* page(ARTICLE),
            "store-remote-asset": {
              data: { reason: "too_large", stored: false },
            },
          },
          {
            wrapVault: (binding) => ({
              ...binding,
              call: (vault, name, args, guard) =>
                Effect.runPromise(
                  Effect.gen(function* () {
                    if (name === "updateCardMetadata" && refusals > 0) {
                      refusals -= 1;
                      throw new Error("the backend unavailable");
                    }
                    return yield* Effect.promise(() =>
                      binding.call(vault, name, args, guard)
                    );
                  })
                ),
            }),
          }
        );

        yield* Effect.promise(() =>
          expect(fetch()).rejects.toThrow("workflow_rpc_unavailable")
        );
        expect(backend.callsTo("updateCardMetadata")).toHaveLength(0);
      })
  );

  describe("raw scrape", () => {
    const LONG_PAGE = `<html><head>
      <meta property="og:title" content="A long read">
      <meta property="og:description" content="${"word ".repeat(400)}">
    </head></html>`;
    const scrapeOf = (html: string) =>
      buildDebugRaw(buildSelectorResultsFromHtml(html, SCRAPE_ELEMENTS));

    it.live(
      "archives a large scrape in R2 and sends the backend only its reference",
      () =>
        Effect.gen(function* () {
          const { backend, fetch, objects, saved } = setup(linkCard(), {
            "fetch-link-page": yield* page(LONG_PAGE),
          });

          expect(yield* Effect.promise(() => fetch())).toEqual({
            status: "success",
          });

          expect(objects.size).toBe(1);
          const [[key, json]] = [...objects];
          expect(JSON.parse(json)).toEqual(scrapeOf(LONG_PAGE));
          const digest = yield* Effect.promise(() => sha256Hex(json));
          expect(key).toBe(
            Result.getOrThrow(
              rawMetadataKey(
                "",
                { id: CARD_ID, userId: USER_ID },
                "linkPreview",
                digest
              )
            )
          );
          expect(key).toContain(
            `/cards/${CARD_ID}/raw-linkPreview/${digest}.json`
          );
          expect(saved()?.status).toBe("completed");
          expect(saved()?.linkPreview).toMatchObject({
            rawSha256: digest,
            rawStorageKey: key,
            title: "A long read",
          });
          expect(saved()?.linkPreview).not.toHaveProperty("raw");
          const [registration] = backend.callsTo("registerObject");
          expect(registration).toMatchObject({
            args: { key, userId: USER_ID },
            guard: { cardId: CARD_ID, rev: 1 },
          });
        })
    );

    it.live(
      "a run an edit replaced writes neither the archive nor the preview",
      () =>
        Effect.gen(function* () {
          const { backend, fetch, objects } = setup(
            linkCard(URL_, { processingRev: 2 }),
            { "fetch-link-page": yield* page(LONG_PAGE) }
          );

          yield* Effect.promise(() =>
            expect(fetch()).rejects.toThrow("stale_processing_revision")
          );
          expect(objects.size).toBe(0);
          expect(backend.callsTo("updateCardMetadata")).toEqual([]);
        })
    );
  });

  describe("cards it cannot fetch for", () => {
    it.live("stores a paused preview while link fetching is paused", () =>
      Effect.gen(function* () {
        const { fakes, fetch, saved } = setup(
          linkCard(),
          {},
          { env: { LINK_FETCH_PAUSED: "true" } }
        );
        expect(yield* Effect.promise(() => fetch())).toEqual({
          errorType: "fetching_paused",
          status: "failed",
        });
        expect(fakes.calls).toEqual([]);
        expect(saved()?.status).toBe("failed");
      })
    );

    it.live("refuses a host that resolves to a private address", () =>
      Effect.gen(function* () {
        const { fakes, fetch, saved } = setup(
          linkCard(),
          {},
          { addresses: ["10.0.0.4"] }
        );
        expect(yield* Effect.promise(() => fetch())).toEqual({
          errorType: "blocked_url",
          status: "failed",
        });
        expect(fakes.calls).toEqual([]);
        expect(saved()?.linkPreview.error.type).toBe("blocked_url");
      })
    );

    test.each([
      [
        "the resolver is down",
        () => Promise.reject(new Error("doh_unavailable")),
      ],
      ["the name has no addresses", () => Promise.resolve([] as string[])],
    ])("retries rather than blocks a link when %s", (_label, resolveDns) =>
      runTest(
        Effect.gen(function* () {
          const { fakes, fetch, saved } = setup(linkCard(), {}, { resolveDns });
          const error = yield* Effect.promise(() =>
            fetch().then(
              () => null,
              (reason: unknown) => reason
            )
          );
          expect(parseLinkMetadataRetryableError(error)).toMatchObject({
            normalizedUrl: URL_,
            type: "network_error",
          });
          expect(fakes.calls).toEqual([]);
          expect(saved()).toBeUndefined();
        })
      )
    );

    it.live(
      "refuses a page whose redirect reached a disallowed destination",
      () =>
        Effect.gen(function* () {
          const { fetch } = setup(linkCard(), {
            "fetch-link-page": {
              data: { fetched: false, reason: "blocked_url" },
            },
          });
          expect(yield* Effect.promise(() => fetch())).toEqual({
            errorType: "blocked_url",
            status: "failed",
          });
        })
    );
  });

  describe("pages that fail", () => {
    test.each([404])(
      "stores a failed preview for HTTP %d, without retrying",
      (status) =>
        runTest(
          Effect.gen(function* () {
            const { fetch, saved } = setup(linkCard(), {
              "fetch-link-page": {
                data: { fetched: false, reason: "http_error", status },
              },
            });
            expect(yield* Effect.promise(() => fetch())).toEqual({
              errorType: "http_error",
              status: "failed",
            });
            expect(saved()?.linkPreview.error).toMatchObject({
              details: { status },
              message: `HTTP ${status}`,
            });
          })
        )
    );

    test.each([
      ["a 429", { reason: "http_error", status: 429 }, /"type":"rate_limit"/],
      ["a failed connection", { reason: "fetch_failed" }, /fetch_failed/],
    ])("retries %s", (_name, data, message) =>
      runTest(
        Effect.gen(function* () {
          const { backend, fetch } = setup(linkCard(), {
            "fetch-link-page": { data: { fetched: false, ...data } },
          });
          yield* Effect.promise(() => expect(fetch()).rejects.toThrow(message));
          expect(backend.callsTo("updateCardMetadata")).toEqual([]);
        })
      )
    );
  });

  describe("social posts", () => {
    const MASTODON_URL = "https://mastodon.social/@Gargron/109311046116149744";

    it.live("never asks a social API on a private address", () =>
      Effect.gen(function* () {
        const { fakes, fetch, network } = setup(
          linkCard(MASTODON_URL),
          {},
          { addresses: ["127.0.0.1"] }
        );
        expect(yield* Effect.promise(() => fetch())).toEqual({
          errorType: "blocked_url",
          status: "failed",
        });
        expect(network.requests).toEqual([]);
        expect(fakes.calls).toEqual([]);
      })
    );
  });
});

describe("link page cache on refresh", () => {
  const titled = (title: string) =>
    `<html><head><meta property="og:title" content="${title}"></head></html>`;

  const setupCached = () => {
    const site = { html: titled("Before the edit") };
    const requests: string[] = [];
    const handle = makeFetcher({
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
          get: () => ({
            fetch: (request: Request) => Effect.runPromise(handle(request)),
          }),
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
    const ops: FilesOpRunner = (spec) =>
      spec.op === ("fetch-link-page" satisfies FilesOp)
        ? filesOp(env, spec)
        : fakes.ops(spec);
    const process = (refresh: boolean) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const card = linkCard();
          const backend = createCardVault(card);
          const deps = testDeps(env, backend.binding, ops, {
            pinnedFetch: createContainerPinnedFetch(env),
            resolveDns: () => Promise.resolve([PUBLIC]),
          });
          const job = {
            ...testJob(env, deps),
            ...(refresh ? { refresh: true } : {}),
          };
          expect(
            yield* Effect.promise(() => runStep(fetchLinkMetadata(job)))
          ).toEqual({
            status: "success",
          });
          const saved = backend.callsTo("updateCardMetadata").at(-1)?.args as {
            linkPreview: { title?: string };
          };
          return saved.linkPreview.title;
        })
      );
    return { network, process, site };
  };

  it.live("a refresh reads the page as it is now and keeps that copy", () =>
    Effect.gen(function* () {
      const { network, process, site } = setupCached();
      expect(yield* Effect.promise(() => process(false))).toBe(
        "Before the edit"
      );

      site.html = titled("After the edit");
      expect(yield* Effect.promise(() => process(false))).toBe(
        "Before the edit"
      );
      expect(network.requests).toHaveLength(1);

      expect(yield* Effect.promise(() => process(true))).toBe("After the edit");
      expect(network.requests).toHaveLength(2);
      expect(yield* Effect.promise(() => process(false))).toBe(
        "After the edit"
      );
      expect(network.requests).toHaveLength(2);
    })
  );
});
