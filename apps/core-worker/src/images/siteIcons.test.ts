import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { handleSiteIconRequest, siteIconKey } from "./siteIcons";

const PNG = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);

interface Stored {
  bytes: Uint8Array;
  type: string;
  uploaded: Date;
}

const fakeBucket = (objects = new Map<string, Stored>()) =>
  ({
    objects,
    get: (key: string) => {
      const object = objects.get(key);
      return Promise.resolve(
        object
          ? {
              body: new Response(object.bytes).body,
              httpEtag: '"stored"',
              httpMetadata: { contentType: object.type },
              uploaded: object.uploaded,
            }
          : null
      );
    },
    put: (
      key: string,
      bytes: ArrayBuffer,
      options: { httpMetadata: { contentType: string } }
    ) => {
      objects.set(key, {
        bytes: new Uint8Array(bytes),
        type: options.httpMetadata.contentType,
        uploaded: new Date(),
      });
      return Promise.resolve();
    },
    delete: (key: string) => {
      objects.delete(key);
      return Promise.resolve();
    },
  }) as unknown as R2Bucket & { objects: Map<string, Stored> };

const run = Effect.fnUntraced(function* (
  path: string,
  {
    bucket = fakeBucket(),
    google = () =>
      new Response(PNG, { headers: { "content-type": "image/png" } }),
    hang = false,
    local = false,
  }: {
    bucket?: ReturnType<typeof fakeBucket>;
    google?: (url: URL) => Response;
    hang?: boolean;
    local?: boolean;
  } = {}
) {
  const asked: URL[] = [];
  const pending: Promise<unknown>[] = [];
  const response = yield* handleSiteIconRequest(
    new Request(`https://files.test${path}`),
    {
      bucket,
      cache: null,
      local,
      fetch: (input) => {
        const url = new URL(
          input instanceof Request ? input.url : String(input)
        );
        asked.push(url);
        // A lookup that never ends, and ignores being aborted.
        return hang
          ? new Promise<Response>(() => undefined)
          : Promise.resolve(google(url));
      },
      waitUntil: (promise) => pending.push(promise),
    }
  );
  yield* Effect.promise(() => Promise.all(pending));
  return { asked, bucket, response };
});

describe("site icons", () => {
  it.live("fetches from Google once and keeps the icon in R2", () =>
    Effect.gen(function* () {
      const first = yield* run("/__site-icons/v1/example.com");
      expect(first.response.status).toBe(200);
      expect(first.response.headers.get("content-type")).toBe("image/png");
      expect(
        new Uint8Array(
          yield* Effect.promise(() => first.response.arrayBuffer())
        )
      ).toEqual(PNG);
      expect(first.asked[0]?.searchParams.get("domain")).toBe("example.com");
      expect(first.bucket.objects.has(siteIconKey("example.com"))).toBe(true);

      const again = yield* run("/__site-icons/v1/example.com", {
        bucket: first.bucket,
      });
      expect(again.response.status).toBe(200);
      expect(again.asked).toHaveLength(0);
    })
  );

  it.live("a site with no icon answers 404", () =>
    Effect.gen(function* () {
      const { response, bucket } = yield* run("/__site-icons/v1/nothing.test", {
        google: () => new Response("globe", { status: 404 }),
      });
      expect(response.status).toBe(404);
      expect(bucket.objects.size).toBe(0);
    })
  );

  it.live("an old icon is still served when Google can't be reached", () =>
    Effect.gen(function* () {
      const bucket = fakeBucket(
        new Map([
          [
            siteIconKey("example.com"),
            { bytes: PNG, type: "image/png", uploaded: new Date(0) },
          ],
        ])
      );
      const { response, asked } = yield* run("/__site-icons/v1/example.com", {
        bucket,
        google: () => new Response("oops", { status: 500 }),
      });
      expect(asked).toHaveLength(1);
      expect(response.status).toBe(200);
    })
  );

  it.live(
    "gives up on a Google that doesn't answer, without keeping the answer",
    () =>
      Effect.gen(function* () {
        const started = Date.now();
        const { response } = yield* run("/__site-icons/v1/example.com", {
          google: () => {
            throw new Error("unused");
          },
          hang: true,
        });
        expect(response.status).toBe(404);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(Date.now() - started).toBeLessThan(6000);
      }),
    10_000
  );

  it.live("a local stack never asks Google", () =>
    Effect.gen(function* () {
      const { response, asked } = yield* run("/__site-icons/v1/example.com", {
        local: true,
      });
      expect(response.status).toBe(404);
      expect(asked).toHaveLength(0);
    })
  );

  it.live("refuses SVG and anything that isn't a plain hostname", () =>
    Effect.gen(function* () {
      const svg = yield* run("/__site-icons/v1/example.com", {
        google: () =>
          new Response("<svg/>", {
            headers: { "content-type": "image/svg+xml" },
          }),
      });
      expect(svg.response.status).toBe(404);
      expect(svg.response.headers.get("cache-control")).toBe("no-store");
      for (const path of [
        "/__site-icons/v1/localhost",
        "/__site-icons/v1/127.0.0.1",
        "/__site-icons/v1/Example.com",
        "/__site-icons/v1/www.example.com",
        "/__site-icons/v1/a/b.com",
        "/__site-icons/v1/exa mple.com",
      ]) {
        const { response, asked } = yield* run(path);
        expect(response.status).toBe(404);
        expect(asked).toHaveLength(0);
      }
    })
  );
});
