import type { Database } from "bun:sqlite";
import { FILES_PENDING_UPLOAD_STALE_AFTER_MS } from "@teak/shared/files/storage";
import {
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect, Layer } from "effect";
import { fakeD1, migratedGlobalDb } from "../backend/test/storage";
import type { FinishedUpload } from "../backend/uploads/finishUpload";
import { GlobalDatabase, Vaults } from "../services";
import { createFakeBatch, createFakeQueue } from "../test/fakeQueue";
import { finishingVaults } from "../test/fakeVault";
import { FakeBucket } from "../test/testsupport";
import type { BackgroundEnv } from "../workflows/runtime";
import {
  APP_FINISHES_WITHIN_MS,
  handleR2EventsBatch as handleBatch,
  MAX_QUEUE_DELAY_SECONDS,
  sweepStalePendingUploads,
} from "./r2Events";

const HOUR_MS = 60 * 60 * 1000;
const NOW = Date.parse("2026-10-16T12:00:00Z");
const PENDING = "users/u1/cards/upload-pending-v2/file/photo.jpg";
const SNAPSHOT = "users/u1/cards/upload-pending-v2/page-snapshot/page";
const DEV_PENDING = "dev/users/u1/cards/upload-pending-v2/file/photo.jpg";

const created = (key: string, uploadedAt: number, action = "PutObject") => ({
  account: "account",
  action,
  bucket: "teak-files-prod",
  eventTime: new Date(uploadedAt).toISOString(),
  object: { eTag: "etag", key, size: 1 },
});

/** What the owner's vault answers, and what it was asked to finish. */
let answer: () => Promise<FinishedUpload>;
let vaults: ReturnType<typeof finishingVaults>;
let global: Database;

beforeEach(() => {
  answer = () => Promise.resolve({ cardId: "card-1", outcome: "made" });
  vaults = finishingVaults(() => answer());
  global = migratedGlobalDb();
  for (const key of [PENDING, SNAPSHOT]) {
    global.run(
      "INSERT INTO account_storage_objects (id, creation_time, user_id, key) VALUES (?, 1, 'teak_owner', ?)",
      [key, key]
    );
  }
});

const handleR2EventsBatch = (...args: Parameters<typeof handleBatch>) =>
  handleBatch(...args).pipe(
    Effect.provide(
      Layer.merge(
        GlobalDatabase.layer(fakeD1(global)),
        Vaults.layer(vaults.namespace)
      )
    )
  );

const setup = () => {
  const bucket = new FakeBucket();
  const events = createFakeQueue();
  const env = {
    BUCKET: bucket as unknown as R2Bucket,
    R2_EVENTS: events.queue,
  };
  return { bucket, env, events };
};

describe("pending upload events", () => {
  const landed = (bucket: FakeBucket, key = PENDING) =>
    bucket.objects.set(key, { bytes: new Uint8Array([1]), uploadedAt: NOW });
  const check = (key = PENDING) => ({
    key,
    kind: "pending-upload-check" as const,
    uploadedAt: NOW,
  });
  const run = Effect.fnUntraced(function* (
    env: Parameters<typeof handleBatch>[1],
    body: unknown,
    at: number
  ) {
    const { batch, outcomes } = createFakeBatch("teak-r2-events", [body]);
    yield* handleR2EventsBatch(batch, env, at);
    expect(outcomes()).toEqual(["ack"]);
  });

  it.live("gives the app a minute, then has the owner's vault finish", () =>
    Effect.gen(function* () {
      const { bucket, env, events } = setup();
      landed(bucket);
      yield* run(env, created(PENDING, NOW), NOW + 20_000);
      expect(vaults.asked).toEqual([]);
      expect(events.sent).toEqual([{ body: check(), delaySeconds: 40 }]);
      yield* run(env, events.sent[0]?.body, NOW + APP_FINISHES_WITHIN_MS);
      expect(vaults.asked).toEqual([["teak_owner", PENDING]]);
      expect(events.sent).toHaveLength(1);
    })
  );

  it.live("leaves a file whose card the app already made", () =>
    Effect.gen(function* () {
      const { env, events } = setup();
      yield* run(env, check(), NOW + 2 * APP_FINISHES_WITHIN_MS);
      expect(vaults.asked).toEqual([]);
      expect(events.sent).toEqual([]);
    })
  );

  it.live("tries a file that isn't finished again, less and less often", () =>
    Effect.gen(function* () {
      const { bucket, env, events } = setup();
      landed(bucket);
      answer = () => Promise.resolve({ outcome: "failed" });
      yield* run(env, check(), NOW + APP_FINISHES_WITHIN_MS);
      yield* run(env, check(), NOW + HOUR_MS);
      yield* run(env, check(), NOW + 20 * HOUR_MS);
      // A vault that can't be reached counts as not finished.
      answer = () => Promise.reject(new Error("vault is restarting"));
      yield* run(env, check(), NOW + 2 * HOUR_MS);
      expect(events.sent.map((sent) => sent.delaySeconds)).toEqual([
        60,
        60 * 60,
        4 * 60 * 60,
        2 * 60 * 60,
      ]);
    })
  );

  it.live("only waits for an upload that sent no card", () =>
    Effect.gen(function* () {
      const { bucket, env, events } = setup();
      landed(bucket);
      landed(bucket, SNAPSHOT);
      answer = () => Promise.resolve({ outcome: "none" });
      yield* run(env, check(), NOW + HOUR_MS);
      yield* run(env, check(SNAPSHOT), NOW + 15 * HOUR_MS);
      expect(vaults.asked).toEqual([["teak_owner", PENDING]]);
      expect(events.sent.map((sent) => sent.delaySeconds)).toEqual([
        MAX_QUEUE_DELAY_SECONDS,
        9 * 60 * 60,
      ]);
    })
  );

  it.live("deletes a pending upload still there after 24 hours", () =>
    Effect.gen(function* () {
      const { bucket, env, events } = setup();
      bucket.objects.set(PENDING, {
        bytes: new Uint8Array([1]),
        uploadedAt: NOW,
      });
      const due = NOW + FILES_PENDING_UPLOAD_STALE_AFTER_MS;
      const { batch, outcomes } = createFakeBatch("teak-r2-events", [
        { key: PENDING, kind: "pending-upload-check", uploadedAt: NOW },
      ]);
      yield* handleR2EventsBatch(batch, env, due);
      expect(outcomes()).toEqual(["ack"]);
      expect(bucket.objects.has(PENDING)).toBe(false);
      expect(events.sent).toEqual([]);
    })
  );

  it.live("keeps an object written again since the event", () =>
    Effect.gen(function* () {
      const { bucket, env } = setup();
      bucket.objects.set(DEV_PENDING, {
        bytes: new Uint8Array([1]),
        uploadedAt: NOW + 20 * HOUR_MS,
      });
      const { batch, outcomes } = createFakeBatch("teak-r2-events-dev", [
        { key: DEV_PENDING, kind: "pending-upload-check", uploadedAt: NOW },
      ]);
      yield* handleR2EventsBatch(batch, env, NOW + 25 * HOUR_MS);
      expect(outcomes()).toEqual(["ack"]);
      expect(bucket.objects.has(DEV_PENDING)).toBe(true);
    })
  );

  it.live(
    "acknowledges objects outside the pending namespace without touching them",
    () =>
      Effect.gen(function* () {
        const { bucket, env, events } = setup();
        const cardFile = "users/u1/cards/card-1/file/photo.jpg";
        bucket.objects.set(cardFile, { bytes: new Uint8Array([1]) });
        const { batch, outcomes } = createFakeBatch("teak-r2-events", [
          created(cardFile, NOW - 2 * FILES_PENDING_UPLOAD_STALE_AFTER_MS),
          created(
            PENDING,
            NOW - 2 * FILES_PENDING_UPLOAD_STALE_AFTER_MS,
            "DeleteObject"
          ),
          created("exports/abc/export.zip", NOW),
          {
            key: "users/u1/cards/upload-pending-v2/../../x",
            kind: "pending-upload-check",
            uploadedAt: 0,
          },
          "not an event",
        ]);
        yield* handleR2EventsBatch(batch, env, NOW);
        expect(outcomes()).toEqual(["ack", "ack", "ack", "ack", "ack"]);
        expect(bucket.objects.has(cardFile)).toBe(true);
        expect(events.sent).toEqual([]);
      })
  );

  it.live("retries the uploads it could not re-queue", () =>
    Effect.gen(function* () {
      const bucket = new FakeBucket();
      const events = createFakeQueue({ failSend: true });
      const { batch, settled } = createFakeBatch("teak-r2-events", [
        created(PENDING, NOW),
      ]);
      yield* handleR2EventsBatch(
        batch,
        { BUCKET: bucket as unknown as R2Bucket, R2_EVENTS: events.queue },
        NOW
      );
      expect(settled[0]).toMatchObject({
        outcome: "retry",
        retryDelaySeconds: 60,
      });
    })
  );
});

describe("weekly pending upload sweep", () => {
  const sweepEnv = (bucket: FakeBucket) =>
    ({
      BUCKET: bucket,
      FILES_BASE: "https://files.example.com",
      FILES_SIGNING_SECRET: "secret",
    }) as unknown as BackgroundEnv;

  it.live("walks both user prefixes to the end", () =>
    Effect.gen(function* () {
      const bucket = new FakeBucket();
      for (let index = 0; index < 10_050; index += 1) {
        bucket.objects.set(
          `users/u1/cards/upload-pending-v2/file/${String(index).padStart(5, "0")}`,
          { bytes: new Uint8Array([1]) }
        );
      }
      bucket.objects.set(DEV_PENDING, { bytes: new Uint8Array([1]) });
      const fresh = "users/u2/cards/upload-pending-v2/file/new";
      bucket.objects.set(fresh, {
        bytes: new Uint8Array([1]),
        uploadedAt: Date.now(),
      });

      expect(yield* sweepStalePendingUploads(sweepEnv(bucket))).toEqual({
        complete: true,
        deleted: 10_051,
      });
      expect([...bucket.objects.keys()]).toEqual([fresh]);
    })
  );

  it.live("stops when its time is up", () =>
    Effect.gen(function* () {
      const bucket = new FakeBucket();
      bucket.objects.set(PENDING, { bytes: new Uint8Array([1]) });
      let time = 0;
      const summary = yield* sweepStalePendingUploads(sweepEnv(bucket), {
        budgetMs: 10,
        clock: () => {
          time += 10;
          return time;
        },
      });
      expect(summary).toEqual({ complete: false, deleted: 0 });
      expect(bucket.objects.has(PENDING)).toBe(true);
    })
  );
});
