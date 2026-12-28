import { test } from "bun:test";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { FETCHER_HEADERS } from "../../fetcher/src/protocol";
import { runOp } from "../test/opsHarness";
import { FakeBucket, JPEG_BYTES } from "../test/testsupport";
import { RendererUnavailable } from "./containerPool";
import { MediaStoreFailed } from "./mediaJobs";
import { remoteAsset } from "./remoteAsset";

const KEY = "users/u1/cards/c1/link-preview-image/abc";

interface FetcherCall {
  body: Record<string, unknown>;
  instance: string;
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

const storeAsset = Effect.fnUntraced(function* (
  answer: (call: FetcherCall) => Response,
  params: Record<string, unknown> = {
    destinationKey: KEY,
    kind: "image",
    url: "https://cdn.example/a.jpg",
  }
) {
  const bucket = new FakeBucket();
  const pool = fetcherPool(answer);
  const { body, outcome } = yield* Effect.promise(() =>
    runOp(
      {
        BUCKET: bucket as never,
        LINK_FETCHER: pool.namespace,
        LINK_FETCHER_INSTANCES: "2",
      },
      "store-remote-asset",
      params
    )
  );
  return { body, bucket, calls: pool.calls, outcome };
});

const imageResponse = () =>
  new Response(JPEG_BYTES, {
    headers: {
      "content-length": String(JPEG_BYTES.byteLength),
      [FETCHER_HEADERS.contentType]: "image/jpeg",
      [FETCHER_HEADERS.height]: "1",
      [FETCHER_HEADERS.width]: "2",
    },
  });

describe("store-remote-asset", () => {
  it.live("stores the fetched image in R2 under the given key", () =>
    Effect.gen(function* () {
      const { body, bucket } = yield* storeAsset(imageResponse);
      expect(body.data).toEqual({
        contentType: "image/jpeg",
        height: 1,
        size: JPEG_BYTES.byteLength,
        stored: true,
        width: 2,
      });
      expect(bucket.puts).toEqual([
        {
          bytes: JPEG_BYTES,
          httpMetadata: { contentType: "image/jpeg" },
          key: KEY,
        },
      ]);
    })
  );

  it.live("refuses an image the fetcher returned without dimensions", () =>
    Effect.gen(function* () {
      const { bucket, outcome } = yield* storeAsset(
        () =>
          new Response(JPEG_BYTES, {
            headers: {
              "content-length": String(JPEG_BYTES.byteLength),
              [FETCHER_HEADERS.contentType]: "image/jpeg",
            },
          })
      );
      expect(outcome).toBe("RENDERER_UNAVAILABLE");
      expect(bucket.puts).toEqual([]);
    })
  );

  test.each([
    ["no declared length", {}],
    [
      "a declared length over the video limit",
      { "content-length": String(51 * 1024 * 1024) },
    ],
  ])("refuses a response with %s and stores nothing", (_name, extra) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { bucket, outcome } = yield* storeAsset(
          () =>
            new Response(new Uint8Array([0, 0, 0, 24]), {
              headers: { [FETCHER_HEADERS.contentType]: "video/mp4", ...extra },
            }),
          {
            destinationKey: KEY,
            kind: "video",
            url: "https://cdn.example/v.mp4",
          }
        );
        expect(outcome).toBe("RENDERER_UNAVAILABLE");
        expect(bucket.puts).toEqual([]);
      })
    )
  );

  test.each([
    { destinationKey: "users/u1/../u2/a", kind: "image", url: "https://a/b" },
    { destinationKey: "other/u1/a", kind: "image", url: "https://a/b" },
    {
      destinationKey: KEY,
      kind: "image",
      pageUrl: "file:///etc",
      url: "https://a/b",
    },
  ])("rejects invalid parameters %#", (params) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { calls, outcome } = yield* storeAsset(imageResponse, params);
        expect(outcome).toBe("INVALID_INPUT");
        expect(calls).toEqual([]);
      })
    )
  );
});

describe("remoteAsset failures, as an Effect", () => {
  const params = {
    destinationKey: KEY,
    kind: "image" as const,
    url: "https://cdn.example/a.jpg",
  };

  it.live("a fetcher error status fails as RENDERER_UNAVAILABLE", () =>
    Effect.gen(function* () {
      const pool = fetcherPool(() => new Response("no", { status: 502 }));
      const error = yield* Effect.flip(
        remoteAsset(
          {
            BUCKET: new FakeBucket() as never,
            LINK_FETCHER: pool.namespace,
            LINK_FETCHER_INSTANCES: "1",
          },
          params
        )
      );
      expect(error).toBeInstanceOf(RendererUnavailable);
      expect((error as RendererUnavailable).reason).toBe("fetcher_status_502");
    })
  );

  it.live("a skip the fetcher reports is a result, not a failure", () =>
    Effect.gen(function* () {
      const pool = fetcherPool(() =>
        Response.json({ reason: "too_large", status: 200 }, { status: 422 })
      );
      const result = yield* remoteAsset(
        {
          BUCKET: new FakeBucket() as never,
          LINK_FETCHER: pool.namespace,
          LINK_FETCHER_INSTANCES: "1",
        },
        params
      );
      expect(result).toMatchObject({ stored: false });
    })
  );

  it.live(
    "an R2 write that fails is MediaStoreFailed, and INTERNAL for the op",
    () =>
      Effect.gen(function* () {
        const pool = fetcherPool(imageResponse);
        const env = {
          BUCKET: {
            put: () => Promise.reject(new Error("r2 write failed")),
          } as never,
          LINK_FETCHER: pool.namespace,
          LINK_FETCHER_INSTANCES: "1",
        };
        const error = yield* Effect.flip(remoteAsset(env, params));
        expect(error).toBeInstanceOf(MediaStoreFailed);
        const { outcome } = yield* Effect.promise(() =>
          runOp(env, "store-remote-asset", params)
        );
        expect(outcome).toBe("INTERNAL");
      })
  );
});
