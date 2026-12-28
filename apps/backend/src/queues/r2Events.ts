import {
  FILES_PENDING_UPLOAD_STALE_AFTER_MS,
  FILES_USER_KEY_ROOTS,
  isPendingUploadKey,
  parseCardObjectKey,
} from "@teak/shared/files/storage";
import { Clock, Data, Effect, Option, Schema } from "effect";
import { tryCall } from "../boundary/call";
import {
  consumeMessages,
  QueueVerdict,
  settleMessages,
} from "../boundary/queue";
import { errorMessage } from "../errors";
import type { FilesOpOutcome } from "../protocol";
import { GlobalDatabase, Queues, Vaults } from "../services";
import { filesOp, filesOpCause } from "../workflows/filesOps";
import type { BackgroundEnv } from "../workflows/runtime";

const R2EventNotification = Schema.Struct({
  action: Schema.String,
  eventTime: Schema.Unknown,
  object: Schema.Struct({ key: Schema.String }),
});

const PendingUploadCheck = Schema.Struct({
  key: Schema.String,
  kind: Schema.Literal("pending-upload-check"),
  uploadedAt: Schema.Finite,
});
export type PendingUploadCheck = typeof PendingUploadCheck.Type;

const decodeR2Message = Schema.decodeUnknownOption(
  Schema.Union([PendingUploadCheck, R2EventNotification])
);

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

const RETRY_IN_A_MINUTE = QueueVerdict.retry(60);

const CLEANUP_CONCURRENCY = 5;

/** How long the app and the upload's own answer have to make the card. */
export const APP_FINISHES_WITHIN_MS = 60 * 1000;

/** The account a stored key belongs to, from D1's ledger. */
const ownerOf = (key: string) =>
  GlobalDatabase.use(({ db: { sql } }) =>
    Effect.map(
      sql<{
        userId: string;
      }>`SELECT user_id AS "userId" FROM account_storage_objects WHERE key = ${key} LIMIT 2`,
      (owners) => (owners.length === 1 ? owners[0]?.userId : undefined)
    )
  );

/**
 * Makes the card of an upload whose app never came back for it. Answers
 * whether the upload is worth trying again before it is a day old.
 */
const finishAbandoned = (
  bucket: R2Bucket,
  key: string
): Effect.Effect<
  "retry" | "settled" | "waits",
  never,
  GlobalDatabase | Vaults
> =>
  Effect.gen(function* () {
    if (!(yield* r2(() => bucket.head(key)))) {
      return "settled";
    }
    if (parseCardObjectKey(key).role !== "file") {
      return "waits";
    }
    const owner = yield* ownerOf(key);
    if (!owner) {
      return "waits";
    }
    const finished = yield* Vaults.use((vaults) =>
      vaults.call(owner, (vault) => vault.finishUpload(owner, key))
    );
    if (finished.outcome === "made") {
      return "settled";
    }
    return finished.outcome === "none" ? "waits" : "retry";
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("[r2-events] a landed file wasn't finished").pipe(
        Effect.annotateLogs({ error: errorMessage(error.cause) }),
        Effect.as("retry" as const)
      )
    ),
    Effect.withSpan("r2Events.finishAbandoned")
  );

/** Tried again once it is twice as old, so about ten times in its day. */
const retryDelaySeconds = (uploadedAt: number, now: number): number =>
  Math.min(
    recheckDelaySeconds(uploadedAt, now),
    Math.ceil(Math.max(now - uploadedAt, APP_FINISHES_WITHIN_MS) / 1000)
  );

/**
 * Pending uploads from R2's events. A minute after a file lands its card is
 * made, if the app hasn't (`finishAbandoned`); one that can't be is tried
 * again, less and less often, and a file still pending after a day is
 * deleted. Every other event is acked untouched.
 */
export const handleR2EventsBatch = (
  batch: MessageBatch<unknown>,
  env: Pick<BackgroundEnv, "BUCKET" | "R2_EVENTS">,
  at?: number
): Effect.Effect<void, never, GlobalDatabase | Vaults> =>
  Effect.gen(function* () {
    const now = at ?? (yield* Clock.currentTimeMillis);
    const later: {
      body: PendingUploadCheck;
      delaySeconds: number;
      message: Message<unknown>;
    }[] = [];
    const landed: {
      body: PendingUploadCheck;
      message: Message<unknown>;
    }[] = [];
    const due = new Map<Message<unknown>, string>();
    for (const message of batch.messages) {
      const pending = pendingUploadOf(message.body);
      if (!pending) {
        message.ack();
        continue;
      }
      const age = now - pending.uploadedAt;
      const body: PendingUploadCheck = {
        kind: "pending-upload-check",
        ...pending,
      };
      if (age >= FILES_PENDING_UPLOAD_STALE_AFTER_MS) {
        due.set(message, pending.key);
      } else if (age < APP_FINISHES_WITHIN_MS) {
        later.push({
          body,
          delaySeconds: Math.min(
            APP_FINISHES_WITHIN_MS / 1000,
            Math.ceil((APP_FINISHES_WITHIN_MS - age) / 1000)
          ),
          message,
        });
      } else {
        landed.push({ body, message });
      }
    }
    yield* Effect.forEach(
      landed,
      ({ body, message }) =>
        Effect.map(finishAbandoned(env.BUCKET, body.key), (outcome) => {
          if (outcome === "settled") {
            message.ack();
            return;
          }
          later.push({
            body,
            delaySeconds:
              outcome === "waits"
                ? recheckDelaySeconds(body.uploadedAt, now)
                : retryDelaySeconds(body.uploadedAt, now),
            message,
          });
        }),
      { concurrency: CLEANUP_CONCURRENCY, discard: true }
    );
    if (later.length > 0) {
      yield* settleMessages(
        later.map(({ message }) => message),
        Queues.use((queues) =>
          queues.sendBatch(
            "R2_EVENTS",
            later.map(({ body, delaySeconds }) => ({ body, delaySeconds }))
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
      const outcome: FilesOpOutcome<CleanupPage> = yield* filesOp(env, {
        op: "cleanup-stale-pending-uploads",
        params: { prefix, ...(cursor ? { cursor } : {}) },
      }).pipe(
        Effect.mapError(
          (error) => new PendingCleanupFailed({ cause: filesOpCause(error) })
        )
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
