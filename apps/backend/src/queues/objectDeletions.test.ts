import { spyOn } from "bun:test";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { OpReportFailed } from "../ops/ops";
import { createFakeBatch, createFakeQueue } from "../test/fakeQueue";
import { FakeBucket } from "../test/testsupport";
import { type FilesOpRunner, filesOp } from "../workflows/filesOps";
import type { BackgroundEnv } from "../workflows/runtime";
import { handleQueueBatch } from "./index";
import {
  handleObjectDeletionBatch,
  queueObjectDeletions,
} from "./objectDeletions";

const key = (index: number) => `users/u1/cards/c1/file/${String(index)}.png`;

const setup = () => {
  const bucket = new FakeBucket();
  for (let index = 0; index < 250; index += 1) {
    bucket.objects.set(key(index), { bytes: new Uint8Array([1]) });
  }
  const env = {
    BUCKET: bucket as unknown as R2Bucket,
    FILES_BASE: "https://files.example.com",
    FILES_SIGNING_SECRET: "secret",
  } as BackgroundEnv;
  return { bucket, env };
};

const ctx = { waitUntil: () => undefined } as unknown as ExecutionContext;

describe("object deletion consumer", () => {
  it.live("deletes each message's keys and acknowledges it", () =>
    Effect.gen(function* () {
      const { bucket, env } = setup();
      const { batch, outcomes } = createFakeBatch("teak-object-deletions", [
        { keys: [key(0), key(1)] },
        { keys: [key(2)] },
      ]);

      yield* handleQueueBatch(batch, env, ctx);

      expect(outcomes()).toEqual(["ack", "ack"]);
      expect(bucket.deleteBatches).toEqual([[key(0), key(1)], [key(2)]]);
      expect(bucket.objects.has(key(0))).toBe(false);
    })
  );

  it.live("retries only the message whose delete failed", () =>
    Effect.gen(function* () {
      const { bucket, env } = setup();
      const { batch, outcomes } = createFakeBatch("teak-object-deletions-dev", [
        { keys: [key(0)] },
        { keys: [key(1)] },
      ]);
      const ops: FilesOpRunner = (spec) =>
        (spec.params.keys as string[]).includes(key(1))
          ? Effect.fail(
              new OpReportFailed({ cause: new Error("r2 unavailable") })
            )
          : filesOp(env, spec);

      yield* handleObjectDeletionBatch(batch, env, ops);

      expect(outcomes()).toEqual(["ack", "retry"]);
      expect(bucket.objects.has(key(1))).toBe(true);
    })
  );

  it.live(
    "drops keys outside the storage namespace instead of retrying forever",
    () =>
      Effect.gen(function* () {
        const { bucket, env } = setup();
        const { batch, outcomes } = createFakeBatch("teak-object-deletions", [
          { keys: ["../etc/passwd", key(3)] },
          { nonsense: true },
        ]);

        yield* handleQueueBatch(batch, env, ctx);

        expect(outcomes()).toEqual(["ack", "ack"]);
        expect(bucket.deleteBatches).toEqual([[key(3)]]);
      })
  );

  it.live(
    "dead letters are acknowledged after they are logged without their keys",
    () =>
      Effect.gen(function* () {
        const { bucket, env } = setup();
        const { batch, outcomes } = createFakeBatch(
          "teak-object-deletions-dlq",
          [{ keys: [key(0)] }]
        );
        const errors = spyOn(console, "error").mockImplementation(
          () => undefined
        );
        const logs = spyOn(console, "log").mockImplementation(() => undefined);
        yield* Effect.gen(function* () {
          yield* handleQueueBatch(batch, env, ctx);
          const logged = JSON.stringify([errors.mock.calls, logs.mock.calls]);
          expect(logged).toContain("cardId");
          expect(logged).toContain("c1");
          expect(logged).not.toContain(key(0));
          expect(logged).not.toContain("u1");
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              errors.mockRestore();
              logs.mockRestore();
            })
          )
        );

        expect(outcomes()).toEqual(["ack"]);
        expect(bucket.objects.has(key(0))).toBe(true);
      })
  );
});

describe("queueObjectDeletions", () => {
  it.live("sends at most a hundred keys per message", () =>
    Effect.gen(function* () {
      const { env } = setup();
      const queue = createFakeQueue();
      const keys = Array.from({ length: 250 }, (_, index) => key(index));

      expect(
        yield* queueObjectDeletions(
          { ...env, OBJECT_DELETIONS: queue.queue as never },
          [...keys, key(0), undefined, "elsewhere/x"]
        )
      ).toBe(250);

      expect(
        queue.sent.map((message) => (message.body as { keys: string[] }).keys)
      ).toEqual([keys.slice(0, 100), keys.slice(100, 200), keys.slice(200)]);
    })
  );

  it.live("without the queue, deletes at once", () =>
    Effect.gen(function* () {
      const { bucket, env } = setup();

      yield* queueObjectDeletions(env, [key(5)]);

      expect(bucket.objects.has(key(5))).toBe(false);
    })
  );
});
