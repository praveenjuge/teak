import {
  FILES_PENDING_UPLOAD_STALE_AFTER_MS,
  FILES_USER_KEY_ROOTS,
  isPendingUploadKey,
} from "@teak/shared/files/storage";
import { Data, Effect, Option, Schema } from "effect";
import { tryCall } from "../boundary/call";
import {
  consumeMessages,
  QueueVerdict,
  settleMessages,
} from "../boundary/queue";
import { errorMessage } from "../errors";
import type { FilesOpOutcome } from "../protocol";
import { Queues } from "../services";
import { callFilesOp } from "../workflows/filesOps";
import type { BackgroundEnv } from "../workflows/runtime";

/** An R2 event notification, as far as this consumer reads it. */
const R2EventNotification = Schema.Struct({
  action: Schema.String,
  eventTime: Schema.Unknown,
  object: Schema.Struct({ key: Schema.String }),
});

/** A pending upload re-queued to be checked once it may be stale. */
const PendingUploadCheck = Schema.Struct({
  key: Schema.String,
  kind: Schema.Literal("pending-upload-check"),
  uploadedAt: Schema.Finite,
});
export type PendingUploadCheck = typeof PendingUploadCheck.Type;

const decodeR2Message = Schema.decodeUnknownOption(
  Schema.Union([PendingUploadCheck, R2EventNotification])
);

/** Queues delays a message by at most 12 hours. */
export const MAX_QUEUE_DELAY_SECONDS = 12 * 60 * 60;

const CREATE_ACTIONS = new Set([
  "CompleteMultipartUpload",
  "CopyObject",
  "PutObject",
]);

export const pendingUploadOf = (
  body: unknown
): { key: string; uploadedAt: number } | null => {
  const decoded = decodeR2Message(body);
  if (Option.isNone(decoded)) {
    return null;
  }
  const message = decoded.value;
  if ("kind" in message) {
    return isPendingUploadKey(message.key)
      ? { key: message.key, uploadedAt: message.uploadedAt }
      : null;
  }
  if (
    !(
      isPendingUploadKey(message.object.key) &&
      CREATE_ACTIONS.has(message.action)
    )
  ) {
    return null;
  }
  const uploadedAt = Date.parse(String(message.eventTime));
  return Number.isFinite(uploadedAt)
    ? { key: message.object.key, uploadedAt }
    : null;
};

export const recheckDelaySeconds = (uploadedAt: number, now: number): number =>
  Math.min(
    MAX_QUEUE_DELAY_SECONDS,
    Math.max(
      1,
      Math.ceil((uploadedAt + FILES_PENDING_UPLOAD_STALE_AFTER_MS - now) / 1000)
    )
  );

/** R2 couldn't be read or written; the message is retried in a minute. */
export class PendingCleanupFailed extends Data.TaggedError(
  "PendingCleanupFailed"
)<{ cause: unknown }> {}

const r2 = <A>(run: () => Promise<A>) =>
  tryCall({
    try: run,
    catch: (cause) => new PendingCleanupFailed({ cause }),
  });

/** Deletes the pending upload once it's stale; a newer one is left alone. */
const deleteIfStale = (bucket: R2Bucket, key: string, now: number) =>
  Effect.gen(function* () {
    const head = yield* r2(() => bucket.head(key));
    if (
      !head ||
      head.uploaded.getTime() > now - FILES_PENDING_UPLOAD_STALE_AFTER_MS
    ) {
      return false;
    }
    yield* r2(() => bucket.delete(key));
    return true;
  });

/** A minute, for R2 or the queue to come back. */
const RETRY_IN_A_MINUTE = QueueVerdict.retry(60);

/** Stale uploads checked at once, each a head and maybe a delete. */
const CLEANUP_CONCURRENCY = 5;

/**
 * Pending uploads from R2's events: an upload not stale yet is re-queued,
 * in one send, to be checked when it may be; a stale one is deleted. Every
 * other event is acked untouched.
 */
export const handleR2EventsBatch = (
  batch: MessageBatch<unknown>,
  env: Pick<BackgroundEnv, "BUCKET" | "R2_EVENTS">,
  now = Date.now()
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const later: { body: PendingUploadCheck; message: Message<unknown> }[] = [];
    const due = new Map<Message<unknown>, string>();
    for (const message of batch.messages) {
      const pending = pendingUploadOf(message.body);
      if (!pending) {
        message.ack();
      } else if (
        pending.uploadedAt + FILES_PENDING_UPLOAD_STALE_AFTER_MS >
        now
      ) {
        later.push({
          body: { kind: "pending-upload-check", ...pending },
          message,
        });
      } else {
        due.set(message, pending.key);
      }
    }
    if (later.length > 0) {
      yield* settleMessages(
        later.map(({ message }) => message),
        Queues.use((queues) =>
          queues.sendBatch(
            "R2_EVENTS",
            later.map(({ body }) => ({
              body,
              delaySeconds: recheckDelaySeconds(body.uploadedAt, now),
            }))
          )
        ).pipe(Effect.provide(Queues.layer(env))),
        ({ cause }) =>
          Effect.logError("[r2-events] pending uploads not re-queued").pipe(
            Effect.annotateLogs({
              count: later.length,
              error: errorMessage(cause),
            }),
            Effect.as(RETRY_IN_A_MINUTE)
          )
      );
    }
    yield* consumeMessages(
      [...due.keys()],
      (message) => deleteIfStale(env.BUCKET, due.get(message) ?? "", now),
      {
        concurrency: CLEANUP_CONCURRENCY,
        onFailure: ({ cause }) =>
          Effect.logError("[r2-events] pending upload cleanup failed").pipe(
            Effect.annotateLogs({ error: errorMessage(cause) }),
            Effect.as(RETRY_IN_A_MINUTE)
          ),
      }
    );
  });

interface CleanupPage {
  cursor: string | null;
  deleted: number;
}
const SWEEP_BUDGET_MS = 5 * 60 * 1000;

export interface PendingSweepSummary {
  complete: boolean;
  deleted: number;
}

export const sweepStalePendingUploads = Effect.fnUntraced(function* (
  env: BackgroundEnv,
  deps: { budgetMs?: number; clock?: () => number } = {}
) {
  const clock = deps.clock ?? Date.now;
  const deadline = clock() + (deps.budgetMs ?? SWEEP_BUDGET_MS);
  let deleted = 0;
  for (const prefix of FILES_USER_KEY_ROOTS) {
    let cursor: string | null = null;
    do {
      if (clock() >= deadline) {
        return { complete: false, deleted };
      }
      const outcome: FilesOpOutcome<CleanupPage> = yield* r2(() =>
        callFilesOp(env, {
          op: "cleanup-stale-pending-uploads",
          params: { prefix, ...(cursor ? { cursor } : {}) },
        })
      );
      if (outcome.kind !== "ok") {
        return yield* new PendingCleanupFailed({
          cause: new Error(`pending_upload_sweep_failed:${outcome.code}`),
        });
      }
      deleted += outcome.data.deleted;
      cursor = outcome.data.cursor;
    } while (cursor);
  }
  return { complete: true, deleted };
});
