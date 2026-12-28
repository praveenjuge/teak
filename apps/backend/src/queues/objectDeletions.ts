import {
  isValidObjectKey,
  parseCardObjectKey,
} from "@teak/shared/files/storage";
import { Data, Effect, Option, Schema } from "effect";
import { consumeMessages, QueueVerdict } from "../boundary/queue";
import { errorMessage } from "../errors";
import { MAX_DISPATCH_DELETE_KEYS } from "../protocol";
import { Queues } from "../services/queues";
import { reportBackgroundError } from "../telemetry/telemetry";
import {
  type FilesOpRunner,
  filesOp,
  filesOpCause,
} from "../workflows/filesOps";
import type { BackgroundEnv } from "../workflows/runtime";

const chunk = <T>(items: T[], size: number): T[][] => {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
};

const ObjectDeletionBody = Schema.Struct({
  keys: Schema.Array(Schema.Unknown),
});
const decodeObjectDeletion = Schema.decodeUnknownOption(ObjectDeletionBody);

const messageKeys = (body: unknown): string[] | null =>
  Option.match(decodeObjectDeletion(body), {
    onNone: () => null,
    onSome: ({ keys }) =>
      keys.filter((key): key is string => typeof key === "string"),
  });

export const queueObjectDeletions = Effect.fnUntraced(function* (
  env: BackgroundEnv,
  keys: readonly (string | undefined)[],
  ops: FilesOpRunner = (spec) => filesOp(env, spec)
) {
  const usable = [
    ...new Set(
      keys.filter(
        (key): key is string => Boolean(key) && isValidObjectKey(key as string)
      )
    ),
  ];
  const batches = chunk(usable, MAX_DISPATCH_DELETE_KEYS);
  if (env.OBJECT_DELETIONS) {
    const bodies = batches.map((batch) => ({ keys: batch }));
    const failed = yield* Queues.use((queues) =>
      queues.sendInBatches("OBJECT_DELETIONS", bodies)
    ).pipe(Effect.provide(Queues.layer(env)));
    const [error] = failed.values();
    if (error !== undefined) {
      return yield* new ObjectDeleteFailed({
        cause: new Error(`object_deletion_queue_failed:${error}`),
      });
    }
    return usable.length;
  }
  for (const batch of batches) {
    yield* deleteKeys(ops, batch);
  }
  return usable.length;
});

export class ObjectDeleteFailed extends Data.TaggedError("ObjectDeleteFailed")<{
  cause: unknown;
}> {}

const deleteKeys = (ops: FilesOpRunner, keys: string[]) =>
  ops({ op: "delete-objects", params: { keys } }).pipe(
    Effect.mapError(
      (error) => new ObjectDeleteFailed({ cause: filesOpCause(error) })
    ),
    Effect.flatMap((outcome) =>
      outcome.kind === "ok"
        ? Effect.void
        : Effect.fail(
            new ObjectDeleteFailed({
              cause: new Error(`object_delete_failed:${outcome.code}`),
            })
          )
    )
  );

const deleteMessageKeys = (message: Message<unknown>, ops: FilesOpRunner) =>
  Effect.gen(function* () {
    const keys = messageKeys(message.body);
    const usable = keys?.filter(isValidObjectKey) ?? [];
    if (!keys || usable.length < keys.length) {
      yield* Effect.logError(
        "[queues/object-deletions] skipped invalid keys"
      ).pipe(
        Effect.annotateLogs({
          id: message.id,
          skipped: keys ? keys.length - usable.length : "body",
        })
      );
    }
    for (const keyBatch of chunk(
      [...new Set(usable)],
      MAX_DISPATCH_DELETE_KEYS
    )) {
      yield* deleteKeys(ops, keyBatch);
    }
  });

/** Messages deleted at once; each is a few R2 batch deletes. */
const DELETION_CONCURRENCY = 5;

export const handleObjectDeletionBatch = (
  batch: MessageBatch<unknown>,
  env: BackgroundEnv,
  ops: FilesOpRunner = (spec) => filesOp(env, spec)
): Effect.Effect<void> =>
  consumeMessages(
    batch.messages,
    (message) => deleteMessageKeys(message, ops),
    {
      concurrency: DELETION_CONCURRENCY,
      onFailure: ({ cause }, message) =>
        Effect.logWarning(
          "[queues/object-deletions] delete failed, retrying"
        ).pipe(
          Effect.annotateLogs({
            attempts: message.attempts,
            error: errorMessage(cause),
            id: message.id,
          }),
          Effect.as(QueueVerdict.retry())
        ),
    }
  );

export const handleObjectDeletionDeadLetters = (
  batch: MessageBatch<unknown>,
  env: BackgroundEnv,
  ctx: Pick<ExecutionContext, "waitUntil"> | undefined
): Effect.Effect<void> =>
  consumeMessages(
    batch.messages,
    (message) =>
      Effect.gen(function* () {
        const keys = messageKeys(message.body) ?? [];
        const sample = keys[0] ? parseCardObjectKey(keys[0]) : {};
        yield* Effect.logError(
          "[queues/object-deletions] gave up deleting objects"
        ).pipe(
          Effect.annotateLogs({
            id: message.id,
            keyCount: keys.length,
            ...sample,
          })
        );
        yield* Effect.promise(() =>
          reportBackgroundError(
            env,
            ctx,
            new Error("object_deletion_dead_lettered"),
            {
              keyCount: keys.length,
              ...(sample.cardId ? { cardId: sample.cardId } : {}),
              ...(sample.role ? { role: sample.role } : {}),
              task: "object-deletions",
            }
          ).catch(() => undefined)
        );
      }),
    { concurrency: 1, onFailure: () => Effect.succeed(QueueVerdict.ack) }
  );
