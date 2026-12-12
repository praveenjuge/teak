import { describe, expect, test } from "bun:test";
import { createFetcherHandler } from "../fetcher/src/handler";
import { FETCHER_PAGE_PATH } from "../fetcher/src/protocol";
import { runOp } from "./test/opsHarness";
import { FakeBucket } from "./test/testsupport";

describe("archive-page", () => {
  const DESTINATION = "users/u1/cards/c1/page-archive/r1-archive.html";
  const SNAPSHOT = "users/u1/cards/upload-pending-v2/page-snapshot/s1";
  const PAGE_URL = "https://site.example/post";

  const gzip = async (text: string | Uint8Array) =>
    new Uint8Array(
      await new Response(
        new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))
      ).arrayBuffer()
    );

  /** Pages come from `html`; the archive is built by the real handler. */
  const fetcherAnswering = (html: string, status = 200) => {
    const paths: string[] = [];
    const handle = createFetcherHandler({
      pinnedFetch: () => Promise.reject(new Error("offline")),
      resolveDns: () => Promise.resolve([]),
    });
    const namespace = {
      get: () => ({
        fetch: (request: Request) => {
          const { pathname } = new URL(request.url);
          paths.push(pathname);
          if (pathname !== FETCHER_PAGE_PATH) {
            return handle(request);
          }
          return Promise.resolve(
            status === 200
              ? Response.json({
                  cacheable: false,
                  charset: "utf-8",
                  html,
                  pageUrl: PAGE_URL,
                  selectors: [],
                })
              : Response.json(
                  { error: "blocked", reason: "blocked_url" },
                  { status }
                )
          );
        },
      }),
      idFromName: (name: string) => name,
    } as unknown as DurableObjectNamespace;
    return { namespace, paths };
  };

  const runArchiveOp = async (
    params: Record<string, unknown>,
    options: {
      fetcher?: ReturnType<typeof fetcherAnswering>;
      seed?: Record<string, Uint8Array>;
    } = {}
  ) => {
    const bucket = new FakeBucket();
    for (const [key, bytes] of Object.entries(options.seed ?? {})) {
      bucket.objects.set(key, { bytes });
    }
    const fetcher =
      options.fetcher ?? fetcherAnswering("<p>From the server</p>");
    const { body, outcome } = await runOp(
      {
        BUCKET: bucket as unknown as R2Bucket,
        LINK_FETCHER: fetcher.namespace,
        LINK_FETCHER_INSTANCES: "1",
      },
      "archive-page",
      {
        capturedAt: 1,
        destinationKey: DESTINATION,
        url: PAGE_URL,
        ...params,
      }
    );
    const written = bucket.objects.get(DESTINATION);
    return {
      body,
      fetcher,
      outcome,
      written: written
        ? {
            contentType: written.httpMetadata?.contentType,
            text: new TextDecoder().decode(written.bytes),
          }
        : null,
    };
  };

  test("archives the extension's snapshot without fetching the page", async () => {
    const result = await runArchiveOp(
      { snapshotKey: SNAPSHOT },
      {
        seed: {
          [SNAPSHOT]: await gzip(
            `<html><head><base href="${PAGE_URL}?seen"></head><body><p>As the browser showed it</p><script>x()</script></body></html>`
          ),
        },
      }
    );
    expect(result.body.data).toMatchObject({
      kind: "full",
      pageUrl: `${PAGE_URL}?seen`,
      source: "extension",
      storageKey: DESTINATION,
      stored: true,
    });
    expect(result.fetcher.paths).toEqual(["/archive-page"]);
    expect(result.written?.contentType).toBe("text/html; charset=utf-8");
    expect(result.written?.text).toContain("As the browser showed it");
    expect(result.written?.text).not.toContain("<script");
  });

  test("without a snapshot, archives the page Teak fetches", async () => {
    const result = await runArchiveOp({});
    expect(result.body.data).toMatchObject({
      source: "server",
      stored: true,
    });
    expect(result.fetcher.paths).toEqual(["/fetch-page", "/archive-page"]);
    expect(result.written?.text).toContain("<p>From the server</p>");
  });

  test("refuses another account's snapshot and writes nothing", async () => {
    const foreign = "users/u2/cards/upload-pending-v2/page-snapshot/s1";
    const result = await runArchiveOp(
      { snapshotKey: foreign },
      { seed: { [foreign]: await gzip("<p>Someone else's page</p>") } }
    );
    expect(result.outcome).toBe("INVALID_INPUT");
    expect(result.body.error).toMatchObject({
      code: "INVALID_INPUT",
      message: "invalid_storage_key",
    });
    expect(result.written).toBeNull();
  });

  test("refuses a key that isn't a pending snapshot", async () => {
    const result = await runArchiveOp({
      snapshotKey: "users/u1/cards/c1/file/report.pdf",
    });
    expect(result.outcome).toBe("INVALID_INPUT");
    expect(result.written).toBeNull();
  });

  test("a gzip bomb is cut at 60 MiB unzipped and falls back to the fetched page", async () => {
    const bomb = await gzip(new Uint8Array(61 * 1024 * 1024));
    expect(bomb.byteLength).toBeLessThan(1024 * 1024);
    const result = await runArchiveOp(
      { snapshotKey: SNAPSHOT },
      { seed: { [SNAPSHOT]: bomb } }
    );
    expect(result.body.data).toMatchObject({ source: "server", stored: true });
    expect(result.fetcher.paths).toEqual([
      "/archive-page",
      "/fetch-page",
      "/archive-page",
    ]);
  });

  test("a page the fetcher refuses stores nothing and says why", async () => {
    const result = await runArchiveOp(
      {},
      { fetcher: fetcherAnswering("", 422) }
    );
    expect(result.body.data).toEqual({ reason: "blocked_url", stored: false });
    expect(result.written).toBeNull();
  });

  test("refuses a destination outside the page-archive role", async () => {
    const result = await runArchiveOp({
      destinationKey: "users/u1/cards/c1/screenshot/r1",
    });
    expect(result.outcome).toBe("INVALID_INPUT");
  });
});
