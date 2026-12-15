import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { exports as cloudflareExports } from "cloudflare:workers";
import { buildFileSigningPayload } from "@teak/shared/files/storage";
import { Effect } from "effect";
import { freezeObject, gatedEnv } from "./deletionGate";
import worker, { type Env, FileReads } from "./index";
import { buildMultipartPartSigningPayload, hmacSha256Hex } from "./protocol";
import { fileCacheTag } from "./storage/fileCache";
import { handleOp, opCall } from "./test/opsHarness";
import {
  FakeBucket,
  fakeHttpEtag,
  makePng,
  withObjectGates,
} from "./test/testsupport";

const SECRET = "test-secret";

const env = (): Env =>
  withObjectGates({
    BUCKET: new FakeBucket() as unknown as R2Bucket,
    FILES_SIGNING_SECRET: SECRET,
  }) as Env;

const signedUrl = async (
  path: string,
  params: { cd?: string; ct?: string } = {},
  expSecondsFromNow = 3600
): Promise<string> => {
  const url = new URL(`https://files.teakvault.com${path}`);
  const key = decodeURIComponent(path.replace(/^\/+/, ""));
  const exp = String(Math.floor(Date.now() / 1000) + expSecondsFromNow);
  const sig = await hmacSha256Hex(
    SECRET,
    buildFileSigningPayload({
      key,
      exp,
      contentType: params.ct ?? "",
      contentDisposition: params.cd ?? "",
    })
  );
  url.searchParams.set("exp", exp);
  url.searchParams.set("sig", sig);
  if (params.ct) {
    url.searchParams.set("ct", params.ct);
  }
  if (params.cd) {
    url.searchParams.set("cd", params.cd);
  }
  return url.toString();
};

describe("core worker handler", () => {
  const seed = (env_: Env): void => {
    (env_.BUCKET as unknown as FakeBucket).objects.set(
      "users/u1/cards/f/x.png",
      {
        bytes: makePng(32, 32),
        httpMetadata: { contentType: "image/png" },
      }
    );
  };

  test("missing gate binding keeps health and preflight available but refuses storage", async () => {
    const missing = {
      BUCKET: new FakeBucket(),
      FILES_SIGNING_SECRET: SECRET,
    } as unknown as Env;
    const ctx = { waitUntil: () => undefined } as never;
    expect(
      (
        await worker.fetch(
          new Request("https://files.teakvault.com/__health"),
          missing,
          ctx
        )
      ).status
    ).toBe(200);
    expect(
      (
        await worker.fetch(
          new Request("https://files.teakvault.com/users/u1/file", {
            method: "OPTIONS",
          }),
          missing,
          ctx
        )
      ).status
    ).toBe(204);
    const response = await worker.fetch(
      new Request(await signedUrl("/users/u1/file")),
      missing,
      ctx
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "object_gate_not_configured",
    });
  });
  test("rejects unsigned downloads without granting any origin access", async () => {
    const response = await worker.fetch(
      new Request("https://files.teakvault.com/users/u1/cards/f/x.png"),
      env(),
      { waitUntil: () => undefined } as never
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  test("serves a correctly signed key containing consecutive dots", async () => {
    const env_ = env();
    const key = "users/u1/cards/f/design..final.png";
    (env_.BUCKET as unknown as FakeBucket).objects.set(key, {
      bytes: makePng(8, 8),
    });
    const response = await worker.fetch(
      new Request(await signedUrl(`/${key}`)),
      env_,
      { waitUntil: () => undefined } as never
    );
    expect(response.status).toBe(200);
  });

  test("allows mutating operations only through signed POST bodies", async () => {
    const env_ = env();
    const legacyHead = await worker.fetch(
      new Request(
        "https://files.teakvault.com/users/u/file.png?op=process-image",
        {
          method: "HEAD",
        }
      ),
      env_,
      { waitUntil: () => undefined } as never
    );
    expect(legacyHead.status).toBe(401);
    const post = await handleOp(
      opCall("create-multipart", {
        contentType: "image/png",
        key: "users/u1/cards/upload/file.png",
      }),
      env_
    );
    expect(post.outcome).toBe("ok");
    expect(post.body).toMatchObject({
      ok: true,
      data: { uploadId: expect.any(String) },
    });
  });

  test("rejects list-objects with a non-users prefix", async () => {
    const response = await handleOp(
      opCall("list-objects", { prefix: "exports/" }),
      env()
    );
    expect(response.outcome).toBe("INVALID_INPUT");
  });

  test("uploads and idempotently completes a signed multipart upload", async () => {
    const env_ = env();
    const bucket = env_.BUCKET as unknown as FakeBucket;
    const key = "users/u1/cards/upload/large.bin";
    const multipart = bucket.createMultipartUpload(key);
    const partNumber = 1;
    const expiresAt = String(Math.floor(Date.now() / 1000) + 600);
    const url = new URL(
      `https://files.teakvault.com/__uploads/v1/${multipart.uploadId}/${partNumber}`
    );
    url.searchParams.set("key", key);
    url.searchParams.set("exp", expiresAt);
    url.searchParams.set(
      "sig",
      await hmacSha256Hex(
        SECRET,
        buildMultipartPartSigningPayload({
          expiresAt,
          key,
          partNumber,
          uploadId: multipart.uploadId,
        })
      )
    );
    const response = await worker.fetch(
      new Request(url, {
        body: new Blob(["hello"]),
        headers: { "content-length": "5" },
        method: "PUT",
      }),
      env_,
      { waitUntil: () => undefined } as never
    );
    expect(response.status).toBe(204);
    expect(response.headers.get("etag")).toBe("etag-1");

    const completionParams = {
      expectedSize: 5,
      key,
      parts: [{ etag: "etag-1", partNumber }],
      uploadId: multipart.uploadId,
    };
    const completed = await handleOp(
      opCall("complete-multipart", completionParams),
      env_
    );
    expect(completed.outcome).toBe("ok");
    expect(completed.body).toMatchObject({
      data: { key, size: 5 },
      ok: true,
    });

    const retried = await handleOp(
      opCall("complete-multipart", completionParams),
      env_
    );
    expect(retried.outcome).toBe("ok");
    expect(retried.body).toMatchObject({
      data: { key, size: 5 },
      ok: true,
    });
  });

  test("size-bound import capabilities preserve 64 MiB parts and 24-hour expiry while rejecting tampering and post-freeze writes", async () => {
    const env_ = env();
    const bucket = env_.BUCKET as unknown as FakeBucket;
    const key = "users/u1/imports/proof/source.zip";
    const multipart = bucket.createMultipartUpload(key);
    const bytes = new Uint8Array(64 * 1024 * 1024);
    const size = bytes.byteLength;
    const expiresAt = String(Math.floor(Date.now() / 1000) + 86_400);
    const url = new URL(
      `https://files.teakvault.com/__uploads/v1/${multipart.uploadId}/1`
    );
    url.searchParams.set("key", key);
    url.searchParams.set("exp", expiresAt);
    url.searchParams.set("sz", String(size));
    url.searchParams.set(
      "sig",
      await hmacSha256Hex(
        SECRET,
        buildMultipartPartSigningPayload({
          key,
          uploadId: multipart.uploadId,
          partNumber: 1,
          expiresAt,
          size,
        })
      )
    );
    const put = (target: URL, bodySize: number) =>
      worker.fetch(
        new Request(target, {
          method: "PUT",
          body: new Blob([bytes.subarray(0, bodySize)]),
          headers: { "content-length": String(bodySize) },
        }),
        env_,
        { waitUntil: () => undefined } as never
      );
    const tampered = new URL(url);
    tampered.searchParams.set("sz", String(size - 1));
    expect((await put(tampered, 1)).status).toBe(403);
    expect((await put(url, 1)).status).toBe(413);
    expect((await put(url, size)).status).toBe(204);
    const frozen = await handleOp(opCall("freeze-object", { key }), env_);
    expect(frozen.outcome).toBe("ok");
    expect((await put(url, size)).status).toBe(409);
  });

  test("refuses a multipart part URL with a malformed upload id instead of crashing", async () => {
    const reported: unknown[] = [];
    const url = new URL(
      "https://files.teakvault.com/__uploads/v1/%E0%A4%A/1?key=users/u1/x&exp=1&sig=00"
    );
    url.searchParams.set("exp", String(Math.floor(Date.now() / 1000) + 600));
    const response = await worker.fetch(
      new Request(url, {
        body: "part",
        headers: { "content-length": "4" },
        method: "PUT",
      }),
      env(),
      { waitUntil: (promise: unknown) => reported.push(promise) } as never
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: { code: "AUTH_INVALID", retryable: false },
      ok: false,
    });
    expect(reported).toEqual([]);
  });

  test("serves signed downloads with nosniff, length, etag, and CORS", async () => {
    const env_ = env();
    seed(env_);
    const response = await worker.fetch(
      new Request(await signedUrl("/users/u1/cards/f/x.png")),
      env_,
      { waitUntil: () => undefined } as never
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(Number(response.headers.get("content-length"))).toBeGreaterThan(0);
    expect(response.headers.get("etag")).toBe(fakeHttpEtag(makePng(32, 32)));
    expect(response.headers.get("accept-ranges")).toBe("bytes");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("cache-control")).toContain("private");
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(bytes.length).toBe(makePng(32, 32).length);
  });

  test("serves a page archive sandboxed, with no scripts and nothing loaded", async () => {
    const env_ = env();
    seed(env_);
    const archiveKey = "users/u1/cards/c1/page-archive/r1-archive.html";
    (env_.BUCKET as unknown as FakeBucket).objects.set(archiveKey, {
      bytes: new TextEncoder().encode("<p>Saved</p>"),
      httpMetadata: { contentType: "text/html; charset=utf-8" },
    });
    const archive = await worker.fetch(
      new Request(await signedUrl(`/${archiveKey}`)),
      env_,
      { waitUntil: () => undefined } as never
    );
    expect(archive.status).toBe(200);
    expect(archive.headers.get("content-security-policy")).toBe(
      "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline' data:; font-src data:"
    );
    expect(archive.headers.get("content-security-policy")).not.toMatch(
      /allow-scripts|allow-same-origin/u
    );
    expect(archive.headers.get("cross-origin-resource-policy")).toBe(
      "cross-origin"
    );
    expect(archive.headers.get("x-content-type-options")).toBe("nosniff");

    const image = await worker.fetch(
      new Request(await signedUrl("/users/u1/cards/f/x.png")),
      env_,
      { waitUntil: () => undefined } as never
    );
    expect(image.headers.get("content-security-policy")).toBeNull();
    expect(image.headers.get("cross-origin-resource-policy")).toBeNull();
  });

  test.each([
    ["image/svg+xml", {}],
    ["text/html; charset=utf-8", {}],
    ["application/octet-stream", { ct: "application/xhtml+xml" }],
    ["text/xml", { ct: "text/plain", cd: "inline" }],
  ] as const)(
    "never runs scripts in a stored %s opened from its signed link",
    async (storedType, params) => {
      const env_ = env();
      const key = "users/u1/cards/c1/article/r1/0.svg";
      (env_.BUCKET as unknown as FakeBucket).objects.set(key, {
        bytes: new TextEncoder().encode(
          '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
        ),
        httpMetadata: { contentType: storedType },
      });
      const served = await worker.fetch(
        new Request(await signedUrl(`/${key}`, params)),
        env_,
        { waitUntil: () => undefined } as never
      );
      expect(served.status).toBe(200);
      const scriptable = /html|xml/u.test(
        served.headers.get("content-type") ?? ""
      );
      const policy = served.headers.get("content-security-policy");
      if (scriptable) {
        expect(policy).toStartWith("sandbox;");
        expect(policy).toContain("default-src 'none'");
      } else {
        expect(policy).toBeNull();
      }
    }
  );

  describe("edge cache", () => {
    const runtime = globalThis as unknown as { caches: { default: Cache } };
    const original = runtime.caches;
    let stored: Map<string, { bytes: ArrayBuffer; headers: Headers }>;

    beforeEach(() => {
      stored = new Map();
      runtime.caches = {
        default: {
          delete: (key: Request) => Promise.resolve(stored.delete(key.url)),
          // Like the Cache API, answers a matching If-None-Match with 304.
          match: (key: Request) => {
            const hit = stored.get(key.url);
            if (!hit) {
              return Promise.resolve(undefined);
            }
            const notModified =
              key.headers.get("if-none-match") === hit.headers.get("ETag");
            return Promise.resolve(
              notModified
                ? new Response(null, { status: 304, headers: hit.headers })
                : new Response(hit.bytes.slice(0), { headers: hit.headers })
            );
          },
          put: async (key: Request, response: Response) => {
            stored.set(key.url, {
              bytes: await response.arrayBuffer(),
              headers: new Headers(response.headers),
            });
          },
        } as unknown as Cache,
      };
    });

    afterEach(() => {
      runtime.caches = original;
    });

    const download = async (env_: Env, headers: HeadersInit = {}) => {
      const pending: Promise<unknown>[] = [];
      const response = await worker.fetch(
        new Request(await signedUrl("/users/u1/cards/f/x.png"), { headers }),
        env_,
        {
          waitUntil: (promise: Promise<unknown>) => pending.push(promise),
        } as never
      );
      await Promise.all(pending);
      return response;
    };

    const countGets = (env_: Env) => {
      const bucket = env_.BUCKET as unknown as FakeBucket;
      const get = bucket.get.bind(bucket);
      const calls = { count: 0 };
      bucket.get = (...args: Parameters<FakeBucket["get"]>) => {
        calls.count += 1;
        return get(...args);
      };
      return calls;
    };

    test("a deleted file is gone even while a signed link to it is valid", async () => {
      const env_ = env();
      seed(env_);
      await (await download(env_)).arrayBuffer();
      expect(stored.size).toBe(1);

      (env_.BUCKET as unknown as FakeBucket).objects.delete(
        "users/u1/cards/f/x.png"
      );

      const etag = fakeHttpEtag(makePng(32, 32));
      expect((await download(env_)).status).toBe(404);
      expect((await download(env_, { "if-none-match": etag })).status).toBe(
        404
      );
      expect(stored.size).toBe(0);
    });

    test("an SVG cached before the sandbox existed is sandboxed on a hit", async () => {
      const env_ = env();
      const key = "users/u1/cards/c1/article/r1/0.svg";
      const bytes = new TextEncoder().encode(
        '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
      );
      (env_.BUCKET as unknown as FakeBucket).objects.set(key, {
        bytes,
        httpMetadata: { contentType: "image/svg+xml" },
      });
      const url = await signedUrl(`/${key}`);
      stored.set(new URL(url).origin + new URL(url).pathname, {
        bytes: bytes.slice().buffer,
        headers: new Headers({
          "Content-Type": "image/svg+xml",
          ETag: fakeHttpEtag(bytes),
        }),
      });
      const gets = countGets(env_);

      const hit = await worker.fetch(new Request(url), env_, {
        waitUntil: () => undefined,
      } as never);
      expect(gets.count).toBe(0);
      expect(hit.headers.get("content-security-policy")).toStartWith(
        "sandbox;"
      );

      const notModified = await worker.fetch(
        new Request(url, { headers: { "if-none-match": fakeHttpEtag(bytes) } }),
        env_,
        { waitUntil: () => undefined } as never
      );
      expect(notModified.status).toBe(304);
      expect(notModified.headers.get("content-security-policy")).toStartWith(
        "sandbox;"
      );
    });
  });
});

describe("Workers Cache file reads", () => {
  const key = "users/u1/cards/f/x.png";

  const setup = () => {
    const env_ = env();
    (env_.BUCKET as unknown as FakeBucket).objects.set(key, {
      bytes: makePng(32, 32),
      httpMetadata: { contentType: "image/png" },
    });
    const reads = new FileReads({ waitUntil: () => undefined } as never, env_);
    const dispatched: Request[] = [];
    const ctx = {
      exports: {
        FileReads: {
          fetch: (request: Request) => {
            dispatched.push(request);
            return reads.fetch(request);
          },
        },
      },
      waitUntil: () => undefined,
    } as never;
    return { ctx, dispatched, env_ };
  };

  test("a whole-file GET goes to FileReads, tagged and kept for the link's life", async () => {
    const { ctx, dispatched, env_ } = setup();
    const response = await worker.fetch(
      new Request(await signedUrl(`/${key}`)),
      env_,
      ctx
    );
    expect(response.status).toBe(200);
    expect(dispatched).toHaveLength(1);
    expect(response.headers.get("Cache-Control")).toStartWith("private");
    const lifetime = Number(
      /max-age=(\d+)/u.exec(
        response.headers.get("Cloudflare-CDN-Cache-Control") ?? ""
      )?.[1]
    );
    expect(lifetime).toBeGreaterThan(3500);
    expect(lifetime).toBeLessThanOrEqual(3600);
    expect(response.headers.get("Cache-Tag")).toBe(
      await Effect.runPromise(fileCacheTag(key))
    );
    expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
  });

  test("a bad signature is refused before the cache, ranges and HEADs stay direct", async () => {
    const { ctx, dispatched, env_ } = setup();
    const url = new URL(await signedUrl(`/${key}`));
    url.searchParams.set("sig", "0".repeat(64));
    const refused = await worker.fetch(new Request(url), env_, ctx);
    expect(refused.status).toBe(403);
    expect(refused.headers.get("Cache-Control")).toBe("no-store");

    const ranged = await worker.fetch(
      new Request(await signedUrl(`/${key}`), {
        headers: { range: "bytes=0-3" },
      }),
      env_,
      ctx
    );
    expect(ranged.ok).toBe(true);
    const head = await worker.fetch(
      new Request(await signedUrl(`/${key}`), { method: "HEAD" }),
      env_,
      ctx
    );
    expect(head.status).toBe(200);
    expect(dispatched).toHaveLength(0);
  });

  test("a revalidation stays direct, so a matching ETag answers 304", async () => {
    const { ctx, dispatched, env_ } = setup();
    const etag = (
      await worker.fetch(
        new Request(await signedUrl(`/${key}`), { method: "HEAD" }),
        env_,
        ctx
      )
    ).headers.get("ETag");
    expect(etag).toMatch(/^"/u);
    const revalidated = await worker.fetch(
      new Request(await signedUrl(`/${key}`), {
        headers: { "if-none-match": etag ?? "" },
      }),
      env_,
      ctx
    );
    expect(revalidated.status).toBe(304);
    expect(revalidated.headers.get("ETag")).toBe(etag);
    const changed = await worker.fetch(
      new Request(await signedUrl(`/${key}`), {
        headers: { "if-none-match": '"stale"' },
      }),
      env_,
      ctx
    );
    expect(changed.status).toBe(200);
    expect((await changed.arrayBuffer()).byteLength).toBeGreaterThan(0);
    expect(dispatched).toHaveLength(0);
  });

  test("a frozen or missing object is a 404 the cache never keeps", async () => {
    const { ctx, env_ } = setup();
    await freezeObject(env_, key);
    const frozen = await worker.fetch(
      new Request(await signedUrl(`/${key}`)),
      env_,
      ctx
    );
    expect(frozen.status).toBe(404);
    expect(frozen.headers.get("Cache-Control")).toBe("no-store");
    expect(frozen.headers.has("Cache-Tag")).toBe(false);
  });

  test("freezing and deleting an object purge its cached copies", async () => {
    const { env_ } = setup();
    const purged: string[][] = [];
    const runtimeExports = cloudflareExports as unknown as Record<
      string,
      unknown
    >;
    runtimeExports.FileReads = {
      purge: (tags: string[]) => {
        purged.push(tags);
        return Promise.resolve();
      },
    };
    try {
      const tag = await Effect.runPromise(fileCacheTag(key));
      await freezeObject(env_, key);
      expect(purged).toEqual([[tag]]);
      await gatedEnv(env_).BUCKET.delete([key]);
      expect(purged).toEqual([[tag], [tag]]);
    } finally {
      runtimeExports.FileReads = undefined;
    }
  });
});

describe("API paths on the marketing host", () => {
  const originalFetch = globalThis.fetch;
  const apiEnv = (): Env => ({
    ...env(),
    API_PUBLIC_HOST: "teakvault.com",
    OBJECT_GATES: undefined,
  });
  const fetchedUrls: string[] = [];
  const stubFetch = () => {
    fetchedUrls.length = 0;
    globalThis.fetch = ((input: RequestInfo | URL) => {
      fetchedUrls.push(input instanceof Request ? input.url : String(input));
      return Promise.resolve(new Response("origin", { status: 200 }));
    }) as typeof fetch;
  };

  test("go to the backend in the same Worker", async () => {
    stubFetch();
    try {
      const response = await worker.fetch(
        new Request("https://teakvault.com/api/v1/me"),
        apiEnv(),
        {} as ExecutionContext
      );
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ code: "UNAUTHORIZED" });
      expect(fetchedUrls).toEqual([]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("paths the backend does not serve fall through to the site's origin", async () => {
    stubFetch();
    try {
      const response = await worker.fetch(
        new Request("https://teakvault.com/apis"),
        apiEnv(),
        {} as ExecutionContext
      );
      expect(await response.text()).toBe("origin");
      expect(fetchedUrls).toEqual(["https://teakvault.com/apis"]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
