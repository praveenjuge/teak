import { spyOn, test } from "bun:test";
import {
  afterEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { opRun } from "./ops";
import { runObserved } from "../services/observability";
import { failureText } from "../test/effects";
import { runOp } from "../test/opsHarness";
import { FakeBucket } from "../test/testsupport";
import { filesOp } from "../workflows/filesOps";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const imageEnv = (run: (...args: unknown[]) => unknown) => {
  const bucket = new FakeBucket();
  bucket.objects.set("users/u1/cards/c1/file/pic.png", {
    bytes: new Uint8Array([1]),
    httpMetadata: { contentType: "image/png" },
  });
  globalThis.fetch = (() =>
    Promise.resolve(
      new Response(new Uint8Array([1, 2, 3]), {
        headers: { "content-type": "image/jpeg" },
      })
    )) as unknown as typeof fetch;
  return {
    AI: { run },
    AI_GATEWAY_ID: "teak-files",
    BUCKET: bucket as unknown as R2Bucket,
  };
};

const GATEWAY_RETRIES = {
  backoff: "exponential",
  maxAttempts: 3,
  retryDelayMs: 250,
};

const gatewayRetriesOf = (options: unknown) =>
  (options as { gateway?: { retries?: unknown } } | undefined)?.gateway
    ?.retries;

describe("a Workers AI provider at capacity", () => {
  test.each([
    ["a 3040 message", () => new Error("3040: Capacity temporarily exceeded")],
    [
      "a 429 status",
      () => Object.assign(new Error("Too busy"), { status: 429 }),
    ],
  ])(
    "answers AI_CAPACITY for an image (%s), not an internal error",
    (_name, error) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const retries: unknown[] = [];
          const { body, outcome } = yield* Effect.promise(() =>
            runOp(
              imageEnv((_model, _input, options) => {
                retries.push(gatewayRetriesOf(options));
                throw error();
              }),
              "generate-image-metadata",
              { sourceKey: "users/u1/cards/c1/file/pic.png" }
            )
          );
          expect(outcome).toBe("AI_CAPACITY");
          expect(body.error?.code).toBe("AI_CAPACITY");
          expect(retries).toEqual([GATEWAY_RETRIES]);
        })
      )
  );

  it.live("answers AI_CAPACITY when reading an image's text", () =>
    Effect.gen(function* () {
      const { body, outcome } = yield* Effect.promise(() =>
        runOp(
          imageEnv(() => {
            throw new Error("3040: Capacity temporarily exceeded");
          }),
          "extract-image-text",
          { sourceKey: "users/u1/cards/c1/file/pic.png" }
        )
      );
      expect(outcome).toBe("AI_CAPACITY");
      expect(body.error?.code).toBe("AI_CAPACITY");
    })
  );

  it.live(
    "a decision has the gateway retry the same way before it answers",
    () =>
      Effect.gen(function* () {
        const retries: unknown[] = [];
        const { body, outcome } = yield* Effect.promise(() =>
          runOp(
            {
              AI: {
                run: (_model: string, _input: unknown, options: unknown) => {
                  retries.push(gatewayRetriesOf(options));
                  throw Object.assign(new Error("busy"), { code: 3040 });
                },
              } as never,
              AI_GATEWAY_ID: "teak-files",
            },
            "decide-card-type",
            { content: "Mint, sage and cream", rulesType: "text" }
          )
        );
        expect(outcome).toBe("AI_CAPACITY");
        expect(body.error?.code).toBe("AI_CAPACITY");
        expect(retries).toEqual([GATEWAY_RETRIES]);
      })
  );
});

it.live("building a deletion does not delete until the op runs", () =>
  Effect.gen(function* () {
    const bucket = new FakeBucket();
    const key = "users/u1/cards/c1/file/lazy.png";
    bucket.objects.set(key, { bytes: new Uint8Array([1]) });
    const deletion = opRun(
      { BUCKET: bucket } as never,
      "delete-object",
      { key },
      { origin: undefined }
    );
    expect(bucket.objects.has(key)).toBe(true);
    yield* deletion;
    expect(bucket.objects.has(key)).toBe(false);
  })
);

it.live(
  "an op takes the AI usage it is attributed to beside its own params",
  () =>
    Effect.gen(function* () {
      const { body, outcome } = yield* Effect.promise(() =>
        runOp(
          {
            AI: {
              run: () => ({
                response: '{"summary":"A note.","tags":["note"]}',
              }),
            } as never,
          } as never,
          "generate-text-metadata",
          {
            aiUsage: { userId: "teak_u1" },
            prompt: "A note",
          }
        )
      );
      expect(body.error).toBeUndefined();
      expect(outcome).toBe("ok");
    })
);

describe("object keys", () => {
  const INVALID_KEYS = ["", "../users/u1/a.png", "elsewhere/a.png"];

  test.each(INVALID_KEYS)("delete-object refuses %p", (key) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const bucket = new FakeBucket();
        bucket.objects.set("elsewhere/a.png", { bytes: new Uint8Array([1]) });
        const { body, outcome } = yield* Effect.promise(() =>
          runOp({ BUCKET: bucket as unknown as R2Bucket }, "delete-object", {
            key,
          })
        );
        expect(outcome).toBe("INVALID_INPUT");
        expect(body.error?.code).toBe("INVALID_INPUT");
        expect(bucket.objects.has("elsewhere/a.png")).toBe(true);
      })
    )
  );

  test.each(INVALID_KEYS)("create-multipart refuses %p", (key) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { body, outcome } = yield* Effect.promise(() =>
          runOp(
            { BUCKET: new FakeBucket() as unknown as R2Bucket },
            "create-multipart",
            { key }
          )
        );
        expect(outcome).toBe("INVALID_INPUT");
        expect(body.error?.code).toBe("INVALID_INPUT");
      })
    )
  );

  it.live("delete-object deletes a key in a user's folder", () =>
    Effect.gen(function* () {
      const bucket = new FakeBucket();
      bucket.objects.set("users/u1/cards/c1/file/a.png", {
        bytes: new Uint8Array([1]),
      });
      const { body } = yield* Effect.promise(() =>
        runOp({ BUCKET: bucket as unknown as R2Bucket }, "delete-object", {
          key: "users/u1/cards/c1/file/a.png",
        })
      );
      expect(body.data).toEqual({ deleted: true });
      expect(bucket.objects.size).toBe(0);
    })
  );
});

describe("a Worker without its public origin", () => {
  const env = (bucket: FakeBucket) => ({
    BUCKET: bucket as unknown as R2Bucket,
    FILES_SIGNING_SECRET: "secret",
  });

  it.live("still runs ops that sign nothing", () =>
    Effect.gen(function* () {
      const outcome = yield* filesOp(env(new FakeBucket()), {
        op: "head-object",
        params: { key: "users/u1/a.png" },
      });
      expect(outcome).toEqual({ data: { exists: false }, kind: "ok" });
    })
  );

  it.live(
    "fails an op that signs its image URLs, rather than sign for another deployment",
    () =>
      Effect.gen(function* () {
        const errors = spyOn(console, "error").mockImplementation(
          () => undefined
        );
        yield* Effect.gen(function* () {
          expect(
            yield* failureText(
              Effect.promise(() =>
                runObserved(
                  filesOp(env(new FakeBucket()), {
                    op: "analyze-image",
                    params: { sourceKey: "users/u1/a.png" },
                  })
                )
              )
            )
          ).toContain("INTERNAL: internal_operation_failed");
          expect(JSON.stringify(errors.mock.calls)).toContain(
            "files_public_origin_not_configured"
          );
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              errors.mockRestore();
            })
          )
        );
      })
  );
});
