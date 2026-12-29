import { test } from "bun:test";
import { exports as cloudflareExports } from "cloudflare:workers";
import { buildFileSigningPayload } from "@teak/shared/files/storage";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  runTest,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { freezeObject, gatedEnv } from "./deletionGate/deletionGate";
import worker, { type Env, FileReads } from "./index";
import {
  buildImageSigningPayload,
  buildMultipartPartSigningPayload,
} from "./protocol";
import { hmacSha256Hex } from "./services/crypto";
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

const signedUrl = (
  path: string,
  params: { cd?: string; ct?: string } = {},
  expSecondsFromNow = 3600
) =>
  Effect.gen(function* () {
    const url = new URL(`https://files.teakvault.com${path}`);
    const key = decodeURIComponent(path.replace(/^\/+/, ""));
    const exp = String(Math.floor(Date.now() / 1000) + expSecondsFromNow);
    const sig = yield* hmacSha256Hex(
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
  });

describe("Worker handler", () => {
  const seed = (env_: Env): void => {
    (env_.BUCKET as unknown as FakeBucket).objects.set(
      "users/u1/cards/f/x.png",
      {
        bytes: makePng(32, 32),
        httpMetadata: { contentType: "image/png" },
      }
    );
  };

  it.live(
    "missing gate binding keeps health and preflight available but refuses storage",
    () =>
      Effect.gen(function* () {
        const missing = {
          BUCKET: new FakeBucket(),
          FILES_SIGNING_SECRET: SECRET,
        } as unknown as Env;
        const ctx = { waitUntil: () => undefined } as never;
        expect(
          (yield* Effect.promise(() =>
            worker.fetch(
              new Request("https://files.teakvault.com/__health"),
              missing,
              ctx
            )
          )).status
        ).toBe(200);
        expect(
          (yield* Effect.promise(() =>
            worker.fetch(
              new Request("https://files.teakvault.com/users/u1/file", {
                method: "OPTIONS",
              }),
              missing,
              ctx
            )
          )).status
        ).toBe(204);
        const awaited0 = yield* signedUrl("/users/u1/file");
        const response = yield* Effect.promise(() =>
          worker.fetch(new Request(awaited0), missing, ctx)
        );
        expect(response.status).toBe(503);
        expect(yield* Effect.promise(() => response.json())).toEqual({
          error: "object_gate_not_configured",
        });
      })
  );
  it.live("rejects unsigned downloads without granting any origin access", () =>
    Effect.gen(function* () {
      const response = yield* Effect.promise(() =>
        worker.fetch(
          new Request("https://files.teakvault.com/users/u1/cards/f/x.png"),
          env(),
          { waitUntil: () => undefined } as never
        )
      );
      expect(response.status).toBe(401);
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
    })
  );

  it.live("serves a correctly signed key containing consecutive dots", () =>
    Effect.gen(function* () {
      const env_ = env();
      const key = "users/u1/cards/f/design..final.png";
      (env_.BUCKET as unknown as FakeBucket).objects.set(key, {
        bytes: makePng(8, 8),
      });
      const awaited1 = yield* signedUrl(`/${key}`);
      const response = yield* Effect.promise(() =>
        worker.fetch(new Request(awaited1), env_, {
          waitUntil: () => undefined,
        } as never)
      );
      expect(response.status).toBe(200);
    })
  );

  it.live("allows mutating operations only through signed POST bodies", () =>
    Effect.gen(function* () {
      const env_ = env();
      const legacyHead = yield* Effect.promise(() =>
        worker.fetch(
          new Request(
            "https://files.teakvault.com/users/u/file.png?op=process-image",
            {
              method: "HEAD",
            }
          ),
          env_,
          { waitUntil: () => undefined } as never
        )
      );
      expect(legacyHead.status).toBe(401);
      const post = yield* Effect.promise(() =>
        handleOp(
          opCall("create-multipart", {
            contentType: "image/png",
            key: "users/u1/cards/upload/file.png",
          }),
          env_
        )
      );
      expect(post.outcome).toBe("ok");
      expect(post.body).toMatchObject({
        ok: true,
        data: { uploadId: expect.any(String) },
      });
    })
  );

  it.live("rejects list-objects with a non-users prefix", () =>
    Effect.gen(function* () {
      const response = yield* Effect.promise(() =>
        handleOp(opCall("list-objects", { prefix: "exports/" }), env())
      );
      expect(response.outcome).toBe("INVALID_INPUT");
    })
  );

  it.live("uploads and idempotently completes a signed multipart upload", () =>
    Effect.gen(function* () {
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
        yield* hmacSha256Hex(
          SECRET,
          buildMultipartPartSigningPayload({
            expiresAt,
            key,
            partNumber,
            uploadId: multipart.uploadId,
          })
        )
      );
      const response = yield* Effect.promise(() =>
        worker.fetch(
          new Request(url, {
            body: new Blob(["hello"]),
            headers: { "content-length": "5" },
            method: "PUT",
          }),
          env_,
          { waitUntil: () => undefined } as never
        )
      );
      expect(response.status).toBe(204);
      expect(response.headers.get("etag")).toBe("etag-1");

      const completionParams = {
        expectedSize: 5,
        key,
        parts: [{ etag: "etag-1", partNumber }],
        uploadId: multipart.uploadId,
      };
      const completed = yield* Effect.promise(() =>
        handleOp(opCall("complete-multipart", completionParams), env_)
      );
      expect(completed.outcome).toBe("ok");
      expect(completed.body).toMatchObject({
        data: { key, size: 5 },
        ok: true,
      });

      const retried = yield* Effect.promise(() =>
        handleOp(opCall("complete-multipart", completionParams), env_)
      );
      expect(retried.outcome).toBe("ok");
      expect(retried.body).toMatchObject({
        data: { key, size: 5 },
        ok: true,
      });
    })
  );

  it.live(
    "size-bound import capabilities preserve 64 MiB parts and 24-hour expiry while rejecting tampering and post-freeze writes",
    () =>
      Effect.gen(function* () {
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
          yield* hmacSha256Hex(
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
          Effect.promise(() =>
            worker.fetch(
              new Request(target, {
                method: "PUT",
                body: new Blob([bytes.subarray(0, bodySize)]),
                headers: { "content-length": String(bodySize) },
              }),
              env_,
              { waitUntil: () => undefined } as never
            )
          );
        const tampered = new URL(url);
        tampered.searchParams.set("sz", String(size - 1));
        expect((yield* put(tampered, 1)).status).toBe(403);
        expect((yield* put(url, 1)).status).toBe(413);
        expect((yield* put(url, size)).status).toBe(204);
        const frozen = yield* Effect.promise(() =>
          handleOp(opCall("freeze-object", { key }), env_)
        );
        expect(frozen.outcome).toBe("ok");
        expect((yield* put(url, size)).status).toBe(409);
      })
  );

  it.live(
    "refuses a multipart part URL with a malformed upload id instead of crashing",
    () =>
      Effect.gen(function* () {
        const reported: unknown[] = [];
        const url = new URL(
          "https://files.teakvault.com/__uploads/v1/%E0%A4%A/1?key=users/u1/x&exp=1&sig=00"
        );
        url.searchParams.set(
          "exp",
          String(Math.floor(Date.now() / 1000) + 600)
        );
        const response = yield* Effect.promise(() =>
          worker.fetch(
            new Request(url, {
              body: "part",
              headers: { "content-length": "4" },
              method: "PUT",
            }),
            env(),
            { waitUntil: (promise: unknown) => reported.push(promise) } as never
          )
        );
        expect(response.status).toBe(403);
        expect(yield* Effect.promise(() => response.json())).toMatchObject({
          error: { code: "AUTH_INVALID", retryable: false },
          ok: false,
        });
        expect(reported).toEqual([]);
      })
  );

  it.live("the web app can read a resized picture, to copy it", () =>
    Effect.gen(function* () {
      const env_ = env();
      seed(env_);
      const key = "users/u1/cards/f/x.png";
      const expiresAt = String(Math.floor(Date.now() / 1000) + 3600);
      const sig = yield* hmacSha256Hex(
        SECRET,
        buildImageSigningPayload({ expiresAt, key, rendition: "grid" })
      );
      const url = `https://files.teakvault.com/__images/v1/grid/${key}?exp=${expiresAt}`;
      // What a copy cached before the header says.
      const cached = {
        exports: {
          FileReads: { fetch: () => Promise.resolve(new Response("picture")) },
        },
        waitUntil: () => undefined,
      } as never;
      const read = (target: string) =>
        Effect.promise(() => worker.fetch(new Request(target), env_, cached));
      const picture = yield* read(`${url}&sig=${sig}`);
      expect(picture.status).toBe(200);
      expect(picture.headers.get("access-control-allow-origin")).toBe("*");
      const refused = yield* read(`${url}&sig=${"0".repeat(64)}`);
      expect(refused.status).toBe(403);
      expect(refused.headers.get("access-control-allow-origin")).toBe("*");
    })
  );

  it.live("serves signed downloads with nosniff, length, etag, and CORS", () =>
    Effect.gen(function* () {
      const env_ = env();
      seed(env_);
      const awaited2 = yield* signedUrl("/users/u1/cards/f/x.png");
      const response = yield* Effect.promise(() =>
        worker.fetch(new Request(awaited2), env_, {
          waitUntil: () => undefined,
        } as never)
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("content-type")).toBe("image/png");
      expect(Number(response.headers.get("content-length"))).toBeGreaterThan(0);
      expect(response.headers.get("etag")).toBe(fakeHttpEtag(makePng(32, 32)));
      expect(response.headers.get("accept-ranges")).toBe("bytes");
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
      expect(response.headers.get("cache-control")).toContain("private");
      const bytes = new Uint8Array(
        yield* Effect.promise(() => response.arrayBuffer())
      );
      expect(bytes.length).toBe(makePng(32, 32).length);
    })
  );

  it.live(
    "serves a page archive sandboxed, with no scripts and nothing loaded",
    () =>
      Effect.gen(function* () {
        const env_ = env();
        seed(env_);
        const archiveKey = "users/u1/cards/c1/page-archive/r1-archive.html";
        (env_.BUCKET as unknown as FakeBucket).objects.set(archiveKey, {
          bytes: new TextEncoder().encode("<p>Saved</p>"),
          httpMetadata: { contentType: "text/html; charset=utf-8" },
        });
        const awaited3 = yield* signedUrl(`/${archiveKey}`);
        const archive = yield* Effect.promise(() =>
          worker.fetch(new Request(awaited3), env_, {
            waitUntil: () => undefined,
          } as never)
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

        const awaited4 = yield* signedUrl("/users/u1/cards/f/x.png");
        const image = yield* Effect.promise(() =>
          worker.fetch(new Request(awaited4), env_, {
            waitUntil: () => undefined,
          } as never)
        );
        expect(image.headers.get("content-security-policy")).toBeNull();
        expect(image.headers.get("cross-origin-resource-policy")).toBeNull();
      })
  );

  test.each([
    ["image/svg+xml", {}],
    ["text/html; charset=utf-8", {}],
    ["application/octet-stream", { ct: "application/xhtml+xml" }],
    ["text/xml", { ct: "text/plain", cd: "inline" }],
  ] as const)(
    "never runs scripts in a stored %s opened from its signed link",
    (storedType, params) =>
      runTest(
        Effect.gen(function* () {
          const env_ = env();
          const key = "users/u1/cards/c1/article/r1/0.svg";
          (env_.BUCKET as unknown as FakeBucket).objects.set(key, {
            bytes: new TextEncoder().encode(
              '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
            ),
            httpMetadata: { contentType: storedType },
          });
          const awaited5 = yield* signedUrl(`/${key}`, params);
          const served = yield* Effect.promise(() =>
            worker.fetch(new Request(awaited5), env_, {
              waitUntil: () => undefined,
            } as never)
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
        })
      )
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
          put: (key: Request, response: Response) =>
            Effect.runPromise(
              Effect.gen(function* () {
                stored.set(key.url, {
                  bytes: yield* Effect.promise(() => response.arrayBuffer()),
                  headers: new Headers(response.headers),
                });
              })
            ),
        } as unknown as Cache,
      };
    });

    afterEach(() => {
      runtime.caches = original;
    });

    const download = (env_: Env, headers: HeadersInit = {}) =>
      Effect.gen(function* () {
        const pending: Promise<unknown>[] = [];
        const awaited6 = yield* signedUrl("/users/u1/cards/f/x.png");
        const response = yield* Effect.promise(() =>
          worker.fetch(new Request(awaited6, { headers }), env_, {
            waitUntil: (promise: Promise<unknown>) => pending.push(promise),
          } as never)
        );
        yield* Effect.promise(() => Promise.all(pending));
        return response;
      });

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

    it.live(
      "a deleted file is gone even while a signed link to it is valid",
      () =>
        Effect.gen(function* () {
          const env_ = env();
          seed(env_);
          const awaited7 = yield* download(env_);
          yield* Effect.promise(() => awaited7.arrayBuffer());
          expect(stored.size).toBe(1);

          (env_.BUCKET as unknown as FakeBucket).objects.delete(
            "users/u1/cards/f/x.png"
          );

          const etag = fakeHttpEtag(makePng(32, 32));
          expect((yield* download(env_)).status).toBe(404);
          expect(
            (yield* download(env_, { "if-none-match": etag })).status
          ).toBe(404);
          expect(stored.size).toBe(0);
        })
    );

    it.live(
      "an SVG cached before the sandbox existed is sandboxed on a hit",
      () =>
        Effect.gen(function* () {
          const env_ = env();
          const key = "users/u1/cards/c1/article/r1/0.svg";
          const bytes = new TextEncoder().encode(
            '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
          );
          (env_.BUCKET as unknown as FakeBucket).objects.set(key, {
            bytes,
            httpMetadata: { contentType: "image/svg+xml" },
          });
          const url = yield* signedUrl(`/${key}`);
          stored.set(new URL(url).origin + new URL(url).pathname, {
            bytes: bytes.slice().buffer,
            headers: new Headers({
              "Content-Type": "image/svg+xml",
              ETag: fakeHttpEtag(bytes),
            }),
          });
          const gets = countGets(env_);

          const hit = yield* Effect.promise(() =>
            worker.fetch(new Request(url), env_, {
              waitUntil: () => undefined,
            } as never)
          );
          expect(gets.count).toBe(0);
          expect(hit.headers.get("content-security-policy")).toStartWith(
            "sandbox;"
          );

          const notModified = yield* Effect.promise(() =>
            worker.fetch(
              new Request(url, {
                headers: { "if-none-match": fakeHttpEtag(bytes) },
              }),
              env_,
              { waitUntil: () => undefined } as never
            )
          );
          expect(notModified.status).toBe(304);
          expect(
            notModified.headers.get("content-security-policy")
          ).toStartWith("sandbox;");
        })
    );
  });
});

/**
 * Workers Cache as Cloudflare documents it: the callee runs on a miss, without
 * the `Range`; a 200 with a CDN lifetime is kept under the caller's key and the
 * `Accept` it varies by; ranges are cut from the kept copy.
 */
const workersCache = (
  callee: (request: Request) => Promise<Response>,
  dispatched: Request[]
) => {
  const copies = new Map<string, { bytes: ArrayBuffer; headers: Headers }>();
  return async (
    request: Request,
    init?: { cf?: { cacheKey?: string } }
  ): Promise<Response> => {
    dispatched.push(request);
    const url = new URL(request.url);
    const key = [
      init?.cf?.cacheKey ?? `${url.pathname}${url.search}`,
      request.headers.get("accept"),
    ].join(" ");
    const range = /^bytes=(\d+)-(\d*)$/u.exec(
      request.headers.get("range") ?? ""
    );
    if (!copies.has(key)) {
      const headers = new Headers(request.headers);
      headers.delete("range");
      const answer = await callee(new Request(request.url, { headers }));
      if (
        answer.status !== 200 ||
        !answer.headers.has("Cloudflare-CDN-Cache-Control")
      ) {
        return answer;
      }
      copies.set(key, {
        bytes: await answer.arrayBuffer(),
        headers: answer.headers,
      });
    }
    const copy = copies.get(key);
    if (!copy) {
      throw new Error("no copy");
    }
    return range
      ? new Response(
          copy.bytes.slice(
            Number(range[1]),
            range[2] ? Number(range[2]) + 1 : undefined
          ),
          { headers: copy.headers, status: 206 }
        )
      : new Response(copy.bytes.slice(0), { headers: copy.headers });
  };
};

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
    const made: string[] = [];
    const pending: Promise<unknown>[] = [];
    const ctx = {
      exports: {
        FileReads: {
          fetch: workersCache((request) => {
            made.push(new URL(request.url).pathname);
            return reads.fetch(request);
          }, dispatched),
        },
      },
      waitUntil: (promise: Promise<unknown>) => pending.push(promise),
    } as never;
    const get = (url: string, headers: HeadersInit = {}) =>
      Effect.promise(() =>
        worker.fetch(new Request(url, { headers }), env_, ctx)
      );
    const settled = Effect.promise(() => Promise.all(pending));
    return { ctx, dispatched, env_, get, made, settled };
  };

  it.live("a whole-file GET goes to FileReads, tagged and kept", () =>
    Effect.gen(function* () {
      const { ctx, dispatched, env_ } = setup();
      const awaited8 = yield* signedUrl(`/${key}`);
      const response = yield* Effect.promise(() =>
        worker.fetch(new Request(awaited8), env_, ctx)
      );
      expect(response.status).toBe(200);
      expect(dispatched).toHaveLength(1);
      expect(response.headers.get("Cache-Control")).toStartWith("private");
      expect(response.headers.get("Cloudflare-CDN-Cache-Control")).toBe(
        "public, max-age=2592000"
      );
      expect(response.headers.get("Cache-Tag")).toBe(yield* fileCacheTag(key));
      expect(
        (yield* Effect.promise(() => response.arrayBuffer())).byteLength
      ).toBeGreaterThan(0);
    })
  );

  it.live(
    "a bad signature is refused before the cache, and HEADs stay direct",
    () =>
      Effect.gen(function* () {
        const { ctx, dispatched, env_ } = setup();
        const url = new URL(yield* signedUrl(`/${key}`));
        url.searchParams.set("sig", "0".repeat(64));
        const refused = yield* Effect.promise(() =>
          worker.fetch(new Request(url), env_, ctx)
        );
        expect(refused.status).toBe(403);
        expect(refused.headers.get("Cache-Control")).toBe("no-store");

        const awaited10 = yield* signedUrl(`/${key}`);
        const head = yield* Effect.promise(() =>
          worker.fetch(new Request(awaited10, { method: "HEAD" }), env_, ctx)
        );
        expect(head.status).toBe(200);
        expect(dispatched).toHaveLength(0);
      })
  );

  it.live(
    "tomorrow's link gets today's copy, but only with its signature",
    () =>
      Effect.gen(function* () {
        const { get, made } = setup();
        yield* get(yield* signedUrl(`/${key}`));
        const tomorrow = yield* signedUrl(`/${key}`, {}, 90_000);
        expect((yield* get(tomorrow)).status).toBe(200);
        expect(made).toHaveLength(1);
        expect((yield* get(`${tomorrow}0`)).status).toBe(403);
        const download = yield* signedUrl(`/${key}`, { cd: "attachment" });
        expect((yield* get(download)).headers.get("Content-Disposition")).toBe(
          "attachment"
        );
        expect(made).toHaveLength(2);
      })
  );

  it.live("browsers that take the same format share a picture's copy", () =>
    Effect.gen(function* () {
      const { dispatched, env_, get } = setup();
      // What it holds doesn't matter, only which copy is asked for.
      (env_.BUCKET as unknown as FakeBucket).objects.delete(key);
      const exp = String(Math.floor(Date.now() / 1000) + 3600);
      const sig = yield* hmacSha256Hex(
        SECRET,
        buildImageSigningPayload({ expiresAt: exp, key, rendition: "grid" })
      );
      const url = `https://files.teakvault.com/__images/v1/grid/${key}?exp=${exp}&sig=${sig}`;
      yield* get(url, { accept: "image/avif,image/webp,image/apng,*/*;q=0.8" });
      yield* get(url, { accept: "image/webp,image/avif,video/*;q=0.8" });
      yield* get(url, { accept: "image/webp,*/*" });
      expect(dispatched.map(({ headers }) => headers.get("accept"))).toEqual([
        "image/avif",
        "image/avif",
        "image/webp",
      ]);
    })
  );

  it.live("a player's second range is cut from the kept copy", () =>
    Effect.gen(function* () {
      const { env_, get, made, settled } = setup();
      const whole = makePng(32, 32);
      const url = yield* signedUrl(`/${key}`);
      const first = yield* get(url, { range: "bytes=0-3" });
      expect(first.ok).toBe(true);
      yield* settled;
      made.length = 0;
      const bucket = env_.BUCKET as unknown as FakeBucket;
      bucket.get = () => new Promise(() => undefined) as never;
      const second = yield* get(url, { range: "bytes=4-7" });
      expect(second.status).toBe(206);
      expect(
        new Uint8Array(yield* Effect.promise(() => second.arrayBuffer()))
      ).toEqual(whole.subarray(4, 8));
      expect(made).toEqual([]);
    })
  );

  it.live("a range with no copy never waits for the whole file", () =>
    Effect.gen(function* () {
      const { env_, get, settled } = setup();
      const bucket = env_.BUCKET as unknown as FakeBucket;
      const read = bucket.get.bind(bucket);
      const wholeReads: string[] = [];
      bucket.get = (...args: Parameters<FakeBucket["get"]>) => {
        if (!args[1]?.range) {
          wholeReads.push(args[0]);
        }
        return read(...args);
      };
      const url = yield* signedUrl(`/${key}`);
      expect((yield* get(url, { range: "bytes=8-" })).ok).toBe(true);
      yield* settled;
      expect(wholeReads).toEqual([]);
    })
  );

  it.live("a revalidation stays direct, so a matching ETag answers 304", () =>
    Effect.gen(function* () {
      const { ctx, dispatched, env_ } = setup();
      const awaited11 = yield* signedUrl(`/${key}`);
      const etag = (yield* Effect.promise(() =>
        worker.fetch(new Request(awaited11, { method: "HEAD" }), env_, ctx)
      )).headers.get("ETag");
      expect(etag).toMatch(/^"/u);
      const awaited12 = yield* signedUrl(`/${key}`);
      const revalidated = yield* Effect.promise(() =>
        worker.fetch(
          new Request(awaited12, {
            headers: { "if-none-match": etag ?? "" },
          }),
          env_,
          ctx
        )
      );
      expect(revalidated.status).toBe(304);
      expect(revalidated.headers.get("ETag")).toBe(etag);
      const awaited13 = yield* signedUrl(`/${key}`);
      const changed = yield* Effect.promise(() =>
        worker.fetch(
          new Request(awaited13, {
            headers: { "if-none-match": '"stale"' },
          }),
          env_,
          ctx
        )
      );
      expect(changed.status).toBe(200);
      expect(
        (yield* Effect.promise(() => changed.arrayBuffer())).byteLength
      ).toBeGreaterThan(0);
      expect(dispatched).toHaveLength(0);
    })
  );

  it.live("a frozen or missing object is a 404 the cache never keeps", () =>
    Effect.gen(function* () {
      const { ctx, env_ } = setup();
      yield* Effect.promise(() => freezeObject(env_, key));
      const awaited14 = yield* signedUrl(`/${key}`);
      const frozen = yield* Effect.promise(() =>
        worker.fetch(new Request(awaited14), env_, ctx)
      );
      expect(frozen.status).toBe(404);
      expect(frozen.headers.get("Cache-Control")).toBe("no-store");
      expect(frozen.headers.has("Cache-Tag")).toBe(false);
    })
  );

  it.live("freezing and deleting an object purge its cached copies", () =>
    Effect.gen(function* () {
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
      yield* Effect.gen(function* () {
        const tag = yield* fileCacheTag(key);
        yield* Effect.promise(() => freezeObject(env_, key));
        expect(purged).toEqual([[tag]]);
        yield* Effect.promise(() => gatedEnv(env_).BUCKET.delete([key]));
        expect(purged).toEqual([[tag], [tag]]);
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            runtimeExports.FileReads = undefined;
          })
        )
      );
    })
  );
});

describe("prepared text", () => {
  const key = "users/u1/cards/f/file/a b.md";
  const ctx = { waitUntil: () => undefined } as never;

  const ask = Effect.fnUntraced(function* (
    view: string,
    {
      bytes = new TextEncoder().encode("# Hi\n\n```ts\nlet a\n```"),
      frozen = false,
      signature,
    }: {
      bytes?: Uint8Array;
      frozen?: boolean;
      signature?: string;
    } = {}
  ) {
    const env_ = env();
    (env_.BUCKET as unknown as FakeBucket).objects.set(key, { bytes });
    if (frozen) {
      yield* Effect.promise(() => freezeObject(env_, key));
    }
    const url = new URL(
      yield* signedUrl(`/${encodeURI(key)}`, { ct: "text/markdown" })
    );
    url.pathname = `/__prepared/v1/${view}${url.pathname}`;
    if (signature) {
      url.searchParams.set("sig", signature);
    }
    return yield* Effect.promise(() =>
      worker.fetch(new Request(url), env_, ctx)
    );
  });

  it.live("answers a file's own signed link, parsed and coloured", () =>
    Effect.gen(function* () {
      const response = yield* ask("markdown");
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toStartWith(
        "application/json"
      );
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
      expect(yield* Effect.promise(() => response.json())).toEqual({
        heading: "Hi",
        kind: "markdown",
        nodes: [
          { children: ["Hi"], tag: "h1" },
          "\n",
          { code: "let a\n", colors: [3, 2, 3, 0], language: "ts", tag: "pre" },
        ],
      });
    })
  );

  it.live("is cached and purged with the file", () =>
    Effect.gen(function* () {
      const env_ = env();
      (env_.BUCKET as unknown as FakeBucket).objects.set(key, {
        bytes: new TextEncoder().encode("a,b"),
      });
      const reads = new FileReads(ctx, env_);
      const url = new URL(yield* signedUrl(`/${encodeURI(key)}`));
      url.pathname = `/__prepared/v1/code-plain${url.pathname}`;
      const response = yield* Effect.promise(() =>
        worker.fetch(new Request(url), env_, {
          exports: { FileReads: reads },
          waitUntil: () => undefined,
        } as never)
      );
      expect(response.headers.get("Cache-Tag")).toBe(yield* fileCacheTag(key));
      expect(yield* Effect.promise(() => response.json())).toEqual({
        code: "a,b",
        colors: null,
        kind: "code",
      });
    })
  );

  it.live("refuses what the file's own link would, and texts too long", () =>
    Effect.gen(function* () {
      const forged = yield* ask("markdown", { signature: "0".repeat(64) });
      expect(forged.status).toBe(403);
      expect((yield* ask("markdown", { frozen: true })).status).toBe(404);
      expect((yield* ask("slides")).status).toBe(404);
      expect((yield* ask("code-cobol")).status).toBe(200);
      const long = new Uint8Array(1024 * 1024 + 1);
      expect((yield* ask("markdown", { bytes: long })).status).toBe(413);
      expect((yield* ask("article", { bytes: long })).status).toBe(200);
    })
  );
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

  it.live("go to the backend in the same Worker", () =>
    Effect.gen(function* () {
      stubFetch();
      yield* Effect.gen(function* () {
        const response = yield* Effect.promise(() =>
          worker.fetch(
            new Request("https://teakvault.com/api/v1/me"),
            apiEnv(),
            {} as ExecutionContext
          )
        );
        expect(response.status).toBe(401);
        expect(yield* Effect.promise(() => response.json())).toMatchObject({
          code: "UNAUTHORIZED",
        });
        expect(fetchedUrls).toEqual([]);
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            globalThis.fetch = originalFetch;
          })
        )
      );
    })
  );

  it.live(
    "paths the backend does not serve fall through to the site's origin",
    () =>
      Effect.gen(function* () {
        stubFetch();
        yield* Effect.gen(function* () {
          const response = yield* Effect.promise(() =>
            worker.fetch(
              new Request("https://teakvault.com/apis"),
              apiEnv(),
              {} as ExecutionContext
            )
          );
          expect(yield* Effect.promise(() => response.text())).toBe("origin");
          expect(fetchedUrls).toEqual(["https://teakvault.com/apis"]);
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              globalThis.fetch = originalFetch;
            })
          )
        );
      })
  );
});
