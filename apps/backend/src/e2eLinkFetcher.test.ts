import { afterAll, describe, expect, test } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { e2eForwardTarget, FakeLinkFetcher } from "../e2e/fakeLinkFetcher";
import { checkLink } from "./ops/linkCheck";
import { createContainerPinnedFetch } from "./media/pinnedHop";
import { archivePage } from "./pageArchive/archivePage";
import { FakeBucket } from "./test/testsupport";

const methods: string[] = [];
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    methods.push(request.method);
    const { pathname } = new URL(request.url);
    const status = Number(/^\/status\/(\d{3})$/u.exec(pathname)?.[1] ?? 200);
    return new Response(request.method === "HEAD" ? null : "page", { status });
  },
});
afterAll(() => server.stop(true));

const ORIGIN = `http://1.1.1.1/teak-e2e-forward/${server.port}`;

const fakeNamespace = {
  get: () => new FakeLinkFetcher(),
  idFromName: (name: string) => name,
} as unknown as DurableObjectNamespace;

const check = (url: string) =>
  checkLink(
    { url },
    {
      hop: createContainerPinnedFetch({
        LINK_FETCHER: fakeNamespace,
        LINK_FETCHER_INSTANCES: "1",
      }),
      lookup: () => Promise.reject(new Error("an address needs no lookup")),
    }
  );

describe("the E2E link fetcher", () => {
  test("forwards only /teak-e2e-forward/<port> paths to that local port", () => {
    expect(e2eForwardTarget(`${ORIGIN}/status/404?x=1`)).toBe(
      `http://127.0.0.1:${server.port}/status/404?x=1`
    );
    expect(e2eForwardTarget("https://example.com/status/404")).toBeNull();
    expect(e2eForwardTarget("not a url")).toBeNull();
  });

  it.live("lets the real link check find a local 404 dead, with a HEAD", () =>
    Effect.gen(function* () {
      methods.length = 0;
      expect(yield* check(`${ORIGIN}/status/404`)).toEqual({
        httpStatus: 404,
        outcome: "dead",
        reason: "http_404",
      });
      expect(methods).toEqual(["HEAD"]);
    })
  );

  it.live("answers like the missing Container for any other hop", () =>
    Effect.gen(function* () {
      expect(yield* check("http://1.1.1.1/status/404")).toEqual({
        outcome: "unsure",
        reason: "fetcher_unavailable",
      });
    })
  );
});

describe("the E2E link fetcher's jobs", () => {
  it.live("builds a page snapshot's saved copy, as the Container does", () =>
    Effect.gen(function* () {
      const bucket = new FakeBucket();
      const page =
        "<!doctype html><html><head><title>snap</title><script>alert(1)</script></head><body><h1>As the browser showed it</h1></body></html>";
      const awaited0 = yield* Effect.promise(() =>
        new Response(
          new Blob([page]).stream().pipeThrough(new CompressionStream("gzip"))
        ).arrayBuffer()
      );
      yield* Effect.promise(() =>
        bucket.put("snapshots/s1.html.gz", new Uint8Array(awaited0))
      );
      const result = yield* archivePage(
        {
          BUCKET: bucket as unknown as R2Bucket,
          LINK_FETCHER: fakeNamespace,
          LINK_FETCHER_INSTANCES: "1",
        },
        {
          capturedAt: 1,
          destinationKey: "copies/c1.html",
          snapshotKey: "snapshots/s1.html.gz",
          url: "https://example.com/snap",
        }
      );
      expect(result).toMatchObject({ kind: "full", stored: true });
      const saved = new TextDecoder().decode(
        bucket.objects.get("copies/c1.html")?.bytes
      );
      expect(saved).toContain("As the browser showed it");
      expect(saved).not.toContain("alert(1)");
    })
  );
});
