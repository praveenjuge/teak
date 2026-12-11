import { describe, expect, test } from "bun:test";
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
      fetch: async (request: Request) => {
        const call = { body: await request.json(), instance };
        calls.push(call);
        return answer(call);
      },
    }),
    idFromName: (name: string) => name,
  };
  return { calls, namespace: namespace as unknown as DurableObjectNamespace };
};

const storeAsset = async (
  answer: (call: FetcherCall) => Response,
  params: Record<string, unknown> = {
    destinationKey: KEY,
    kind: "image",
    url: "https://cdn.example/a.jpg",
  }
) => {
  const bucket = new FakeBucket();
  const pool = fetcherPool(answer);
  const { body, outcome } = await runOp(
    {
      BUCKET: bucket as never,
      LINK_FETCHER: pool.namespace,
      LINK_FETCHER_INSTANCES: "2",
    },
    "store-remote-asset",
    params
  );
  return { body, bucket, calls: pool.calls, outcome };
};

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
  test("stores the fetched image in R2 under the given key", async () => {
    const { body, bucket } = await storeAsset(imageResponse);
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
  });

  test("refuses an image the fetcher returned without dimensions", async () => {
    const { bucket, outcome } = await storeAsset(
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
  });

  test.each([
    ["no declared length", {}],
    [
      "a declared length over the video limit",
      { "content-length": String(51 * 1024 * 1024) },
    ],
  ])("refuses a response with %s and stores nothing", async (_name, extra) => {
    const { bucket, outcome } = await storeAsset(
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
  });

  test.each([
    { destinationKey: "users/u1/../u2/a", kind: "image", url: "https://a/b" },
    { destinationKey: "other/u1/a", kind: "image", url: "https://a/b" },
    {
      destinationKey: KEY,
      kind: "image",
      pageUrl: "file:///etc",
      url: "https://a/b",
    },
  ])("rejects invalid parameters %#", async (params) => {
    const { calls, outcome } = await storeAsset(imageResponse, params);
    expect(outcome).toBe("INVALID_INPUT");
    expect(calls).toEqual([]);
  });
});

describe("remoteAsset failures, as an Effect", () => {
  const params = {
    destinationKey: KEY,
    kind: "image" as const,
    url: "https://cdn.example/a.jpg",
  };

  test("a fetcher error status fails as RENDERER_UNAVAILABLE", async () => {
    const pool = fetcherPool(() => new Response("no", { status: 502 }));
    const error = await Effect.runPromise(
      Effect.flip(
        remoteAsset(
          {
            BUCKET: new FakeBucket() as never,
            LINK_FETCHER: pool.namespace,
            LINK_FETCHER_INSTANCES: "1",
          },
          params
        )
      )
    );
    expect(error).toBeInstanceOf(RendererUnavailable);
    expect((error as RendererUnavailable).reason).toBe("fetcher_status_502");
  });

  test("a skip the fetcher reports is a result, not a failure", async () => {
    const pool = fetcherPool(() =>
      Response.json({ reason: "too_large", status: 200 }, { status: 422 })
    );
    const result = await Effect.runPromise(
      remoteAsset(
        {
          BUCKET: new FakeBucket() as never,
          LINK_FETCHER: pool.namespace,
          LINK_FETCHER_INSTANCES: "1",
        },
        params
      )
    );
    expect(result).toMatchObject({ stored: false });
  });

  test("an R2 write that fails is MediaStoreFailed, and INTERNAL for the op", async () => {
    const pool = fetcherPool(imageResponse);
    const env = {
      BUCKET: {
        put: () => Promise.reject(new Error("r2 write failed")),
      } as never,
      LINK_FETCHER: pool.namespace,
      LINK_FETCHER_INSTANCES: "1",
    };
    const error = await Effect.runPromise(
      Effect.flip(remoteAsset(env, params))
    );
    expect(error).toBeInstanceOf(MediaStoreFailed);
    const { outcome } = await runOp(env, "store-remote-asset", params);
    expect(outcome).toBe("INTERNAL");
  });
});
