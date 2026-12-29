import { describe, expect, test } from "bun:test";
import { it, runTest } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { FinishedUpload } from "../backend/uploads/finishUpload";
import { freezeObject } from "../deletionGate/deletionGate";
import worker, { type Env } from "../index";
import { buildUploadSigningPayload } from "../protocol";
import { hmacSha256Hex } from "../services/crypto";
import { finishingVaults } from "../test/fakeVault";
import { handleOp, opCall } from "../test/opsHarness";
import { FakeBucket, withObjectGates } from "../test/testsupport";

const SECRET = "test-secret";

const env = (): Env =>
  withObjectGates({
    BUCKET: new FakeBucket() as unknown as R2Bucket,
    FILES_SIGNING_SECRET: SECRET,
  }) as Env;

interface UploadUrlOptions {
  boundSize?: number | null;
  cardFor?: string;
  contentType?: string;
  expSecondsFromNow?: number;
  key?: string;
}

const signedUploadRequest = (
  body: Uint8Array | null,
  {
    boundSize = null,
    cardFor,
    contentType = "text/plain",
    expSecondsFromNow = 600,
    key = "users/u1/cards/file/abc-test.txt",
  }: UploadUrlOptions = {},
  overrides: Record<string, string> = {}
) =>
  Effect.gen(function* () {
    const url = new URL(`https://files.teakvault.com/__upload/v1/${key}`);
    const exp = String(Math.floor(Date.now() / 1000) + expSecondsFromNow);
    const sig = yield* hmacSha256Hex(
      SECRET,
      buildUploadSigningPayload({
        cardFor,
        contentType,
        expiresAt: exp,
        key: decodeURIComponent(key),
        size: boundSize,
      })
    );
    url.searchParams.set("exp", exp);
    url.searchParams.set("sig", sig);
    if (cardFor) {
      url.searchParams.set("card", cardFor);
    }
    if (contentType) {
      url.searchParams.set("ct", contentType);
    }
    if (boundSize !== null) {
      url.searchParams.set("sz", String(boundSize));
    }
    for (const [name, value] of Object.entries(overrides)) {
      if (value === "") {
        url.searchParams.delete(name);
      } else {
        url.searchParams.set(name, value);
      }
    }
    return new Request(url.toString(), {
      body: body === null ? undefined : body,
      method: "PUT",
      headers:
        body === null
          ? { "x-teak-request-id": crypto.randomUUID() }
          : {
              "content-length": String(body.byteLength),
              "content-type": `${contentType}; charset=utf-8`,
              "x-teak-request-id": crypto.randomUUID(),
            },
    });
  });

describe("signed single-file uploads", () => {
  it.live(
    "accepts a valid upload and stores the object with signed metadata",
    () =>
      Effect.gen(function* () {
        const bucket = new FakeBucket();
        const envWithBucket = withObjectGates({
          BUCKET: bucket,
          FILES_SIGNING_SECRET: SECRET,
        }) as Env;
        const bytes = new TextEncoder().encode("hello teak");
        const awaited0 = yield* signedUploadRequest(bytes, {
          boundSize: bytes.byteLength,
        });
        const response = yield* Effect.promise(() =>
          worker.fetch(awaited0, envWithBucket, {
            waitUntil: () => undefined,
          } as never)
        );
        expect(response.status).toBe(200);
        const payload = (yield* Effect.promise(() => response.json())) as {
          data: { etag: string; key: string; size: number };
          ok: boolean;
        };
        expect(payload.ok).toBe(true);
        expect(payload.data.key).toBe("users/u1/cards/file/abc-test.txt");
        expect(payload.data.size).toBe(bytes.byteLength);
        expect(payload.data.etag).toBeTruthy();
        expect(response.headers.get("etag")).toBe(payload.data.etag);
        const stored = bucket.objects.get("users/u1/cards/file/abc-test.txt");
        expect(stored?.httpMetadata?.contentType).toBe("text/plain");
        expect(
          new TextDecoder().decode(stored?.bytes ?? new Uint8Array())
        ).toBe("hello teak");
      })
  );

  it.live("starts the renderer while a video comes in, and only then", () =>
    Effect.gen(function* () {
      const asked: string[] = [];
      const worldEnv = {
        ...env(),
        MEDIA_RENDERER: {
          get: () => ({
            fetch: (request: Request) => {
              asked.push(new URL(request.url).pathname);
              return Promise.resolve(Response.json({}));
            },
          }),
          idFromName: (name: string) => ({ name }),
        },
      } as unknown as Env;
      const bytes = new TextEncoder().encode("x");
      const send = Effect.fnUntraced(function* (
        contentType: string,
        overrides?: Record<string, string>
      ) {
        const request = yield* signedUploadRequest(
          bytes,
          { contentType },
          overrides
        );
        yield* Effect.promise(() =>
          worker.fetch(request, worldEnv, {
            waitUntil: () => undefined,
          } as never)
        );
      });
      yield* send("image/png");
      yield* send("video/mp4", { sig: "0".repeat(64) });
      expect(asked).toEqual([]);
      yield* send("video/mp4");
      expect(asked).toEqual(["/health"]);
    })
  );

  it.live("rejects expired signatures", () =>
    Effect.gen(function* () {
      const awaited1 = yield* signedUploadRequest(
        new TextEncoder().encode("x"),
        {
          expSecondsFromNow: -10,
        }
      );
      const response = yield* Effect.promise(() =>
        worker.fetch(awaited1, env(), { waitUntil: () => undefined } as never)
      );
      expect(response.status).toBe(410);
    })
  );

  it.live("rejects signatures too far in the future", () =>
    Effect.gen(function* () {
      const awaited2 = yield* signedUploadRequest(
        new TextEncoder().encode("x"),
        {
          expSecondsFromNow: 60 * 60 * 24 * 30,
        }
      );
      const response = yield* Effect.promise(() =>
        worker.fetch(awaited2, env(), { waitUntil: () => undefined } as never)
      );
      expect(response.status).toBe(403);
    })
  );

  it.live("rejects tampered signatures", () =>
    Effect.gen(function* () {
      const awaited3 = yield* signedUploadRequest(
        new TextEncoder().encode("x"),
        {},
        { sig: "0".repeat(64) }
      );
      const response = yield* Effect.promise(() =>
        worker.fetch(awaited3, env(), { waitUntil: () => undefined } as never)
      );
      expect(response.status).toBe(403);
    })
  );

  it.live("rejects content type mismatch between signature and request", () =>
    Effect.gen(function* () {
      const awaited4 = yield* signedUploadRequest(
        new TextEncoder().encode("x"),
        {},
        { ct: "image/png" }
      );
      const response = yield* Effect.promise(() =>
        worker.fetch(awaited4, env(), { waitUntil: () => undefined } as never)
      );
      expect(response.status).toBe(403);
    })
  );

  it.live("binds the signature to the exact object key", () =>
    Effect.gen(function* () {
      const signed = yield* signedUploadRequest(new TextEncoder().encode("x"));
      const url = new URL(signed.url);
      url.pathname = "/__upload/v1/users/u1/cards/file/other.txt";
      const response = yield* Effect.promise(() =>
        worker.fetch(
          new Request(url.toString(), {
            body: new TextEncoder().encode("x"),
            method: "PUT",
            headers: {
              "content-length": "1",
              "content-type": "text/plain",
            },
          }),
          env(),
          { waitUntil: () => undefined } as never
        )
      );
      expect(response.status).toBe(403);
    })
  );

  it.live("rejects path traversal keys", () =>
    Effect.gen(function* () {
      for (const key of [
        "users/../secrets/x.txt",
        "users/u1//double/x.txt",
        "not-users/u1/x.txt",
      ]) {
        const awaited5 = yield* signedUploadRequest(
          new TextEncoder().encode("x"),
          { key }
        );
        const response = yield* Effect.promise(() =>
          worker.fetch(awaited5, env(), { waitUntil: () => undefined } as never)
        );
        expect(response.status).toBe(400);
      }
    })
  );

  it.live("requires Content-Length", () =>
    Effect.gen(function* () {
      const request = yield* signedUploadRequest(null);
      const response = yield* Effect.promise(() =>
        worker.fetch(request, env(), {
          waitUntil: () => undefined,
        } as never)
      );
      expect(response.status).toBe(411);
    })
  );

  it.live("enforces a bound size mismatch", () =>
    Effect.gen(function* () {
      const bytes = new TextEncoder().encode("hello");
      const request = yield* signedUploadRequest(bytes, { boundSize: 999 });
      const response = yield* Effect.promise(() =>
        worker.fetch(request, env(), {
          waitUntil: () => undefined,
        } as never)
      );
      expect(response.status).toBe(409);
    })
  );
});

describe("an upload that makes its card", () => {
  const OWNER = "teak_owner";
  const KEY = "users/u1/cards/file/abc-test.txt";
  const send = Effect.fnUntraced(function* (
    worldEnv: Env,
    options: UploadUrlOptions = { cardFor: OWNER },
    overrides: Record<string, string> = {}
  ) {
    const request = yield* signedUploadRequest(
      new TextEncoder().encode("x"),
      options,
      overrides
    );
    const response = yield* Effect.promise(() =>
      worker.fetch(request, worldEnv, { waitUntil: () => undefined } as never)
    );
    const { data } = (yield* Effect.promise(() => response.json())) as {
      data?: { appUrl?: string; cardId?: string };
    };
    return { data, status: response.status };
  });
  const withVault = (answer: () => Promise<FinishedUpload>) => {
    const { asked, namespace } = finishingVaults(answer);
    return { asked, env: { ...env(), USER_VAULT: namespace } as Env };
  };
  const made = () =>
    Promise.resolve<FinishedUpload>({ cardId: "card-1", outcome: "made" });

  it.live("answers the card its owner's vault made", () =>
    Effect.gen(function* () {
      const world = withVault(made);
      const { data, status } = yield* send(world.env);
      expect(status).toBe(200);
      expect(data).toMatchObject({
        appUrl: expect.stringContaining("card-1"),
        cardId: "card-1",
      });
      expect(world.asked).toEqual([[OWNER, KEY]]);
    })
  );

  it.live("holds the request open until the card is made", () =>
    Effect.gen(function* () {
      const world = withVault(made);
      const request = yield* signedUploadRequest(
        new TextEncoder().encode("x"),
        { cardFor: OWNER }
      );
      const held: Promise<unknown>[] = [];
      // The client is gone, so nothing waits for this answer.
      worker
        .fetch(request, world.env, {
          waitUntil: (work: Promise<unknown>) => held.push(work),
        } as never)
        .catch(() => undefined);
      while (held.length === 0) {
        yield* Effect.sleep(1);
      }
      yield* Effect.promise(() => Promise.all(held));
      expect(world.asked).toEqual([[OWNER, KEY]]);
    })
  );

  it.live("still takes the file when no card could be made", () =>
    Effect.gen(function* () {
      for (const answer of [
        () => Promise.resolve<FinishedUpload>({ outcome: "failed" }),
        () => Promise.reject(new Error("vault is restarting")),
      ]) {
        const { data, status } = yield* send(withVault(answer).env);
        expect(status).toBe(200);
        expect(data?.cardId).toBeUndefined();
      }
    })
  );

  it.live("answers the card to a file sent again after it was made", () =>
    Effect.gen(function* () {
      const world = withVault(made);
      yield* Effect.promise(() => freezeObject(world.env as never, KEY));
      expect(yield* send(world.env)).toMatchObject({
        data: { cardId: "card-1" },
        status: 200,
      });
    })
  );

  it.live("asks no vault without a signed owner", () =>
    Effect.gen(function* () {
      const world = withVault(made);
      expect((yield* send(world.env, {})).data?.cardId).toBeUndefined();
      expect((yield* send(world.env, {}, { card: OWNER })).status).toBe(403);
      expect(
        (yield* send(world.env, { cardFor: OWNER }, { card: "teak_other" }))
          .status
      ).toBe(403);
      expect(world.asked).toEqual([]);
    })
  );
});

describe("additive files ops", () => {
  it.live("rejects cleanup outside the bounded user namespaces", () =>
    Effect.gen(function* () {
      const response = yield* Effect.promise(() =>
        handleOp(
          opCall("cleanup-stale-pending-uploads", {
            pendingCardId: "card-1",
            prefix: "exports/",
            staleBefore: Date.now(),
          }),
          env()
        )
      );
      expect(response.outcome).toBe("INVALID_INPUT");
    })
  );

  test.each(["exportsx/h1/job.zip", "exports/../users/u1/a.txt"])(
    "delete-objects rejects %s",
    (key) =>
      runTest(
        Effect.gen(function* () {
          const response = yield* Effect.promise(() =>
            handleOp(opCall("delete-objects", { keys: [key] }), env())
          );
          expect(response.outcome).toBe("INVALID_INPUT");
        })
      )
  );

  it.live("delete-objects rejects an oversized batch", () =>
    Effect.gen(function* () {
      const response = yield* Effect.promise(() =>
        handleOp(
          opCall("delete-objects", {
            keys: Array.from(
              { length: 101 },
              (_, index) => `users/u1/${index}`
            ),
          }),
          env()
        )
      );
      expect(response.outcome).toBe("INVALID_INPUT");
    })
  );
});

it.live(
  "frozen signed upload returns a conflict without replacing stored bytes",
  () =>
    Effect.gen(function* () {
      const testEnv = env();
      const key = "users/u1/cards/file/frozen.txt";
      const original = new TextEncoder().encode("keep these bytes");
      const awaited6 = yield* signedUploadRequest(original, { key });
      expect(
        (yield* Effect.promise(() =>
          worker.fetch(awaited6, testEnv, {
            waitUntil: () => undefined,
          } as never)
        )).status
      ).toBe(200);
      expect(yield* Effect.promise(() => freezeObject(testEnv, key))).toBe(
        true
      );
      const awaited7 = yield* signedUploadRequest(
        new TextEncoder().encode("late replacement"),
        {
          key,
        }
      );
      const response = yield* Effect.promise(() =>
        worker.fetch(awaited7, testEnv, { waitUntil: () => undefined } as never)
      );
      expect(response.status).toBe(409);
      expect(yield* Effect.promise(() => response.json())).toMatchObject({
        ok: false,
        error: { code: "CONFLICT" },
      });
      expect(
        (testEnv.BUCKET as unknown as FakeBucket).objects.get(key)?.bytes
      ).toEqual(original);
    })
);

it.live(
  "unexpected storage failures remain internal errors and retain the pending write fence",
  () =>
    Effect.gen(function* () {
      const testEnv = env();
      const key = "users/u1/cards/file/unknown-write.txt";
      testEnv.BUCKET.put = () =>
        Promise.reject(new Error("object_gate_write_409"));
      const awaited8 = yield* signedUploadRequest(
        new TextEncoder().encode("unknown outcome"),
        {
          key,
        }
      );
      const response = yield* Effect.promise(() =>
        worker.fetch(awaited8, testEnv, { waitUntil: () => undefined } as never)
      );
      expect(response.status).toBe(500);
      expect(yield* Effect.promise(() => response.json())).toMatchObject({
        ok: false,
        error: { code: "INTERNAL" },
      });
      expect(yield* Effect.promise(() => freezeObject(testEnv, key))).toBe(
        false
      );
    })
);
