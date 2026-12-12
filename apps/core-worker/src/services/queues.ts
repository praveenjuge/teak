import { Context, Data, Effect, Layer } from "effect";
import { tryCall } from "../boundary/call";
import { planSendBatches } from "../queues/sendBatch";

/** The Worker's queue producers, by binding name. */
export type QueueName =
  | "AI_BACKFILL"
  | "OBJECT_DELETIONS"
  | "R2_EVENTS"
  | "SWEEPS";

export type QueuesEnv = Partial<Record<QueueName, Queue<unknown>>>;

/**
 * A send failed, or the queue isn't bound (`cause` is then
 * `<queue>_queue_missing`, as `ai_backfill_queue_missing`).
 */
export class QueueSendFailed extends Data.TaggedError("QueueSendFailed")<{
  cause: unknown;
  queue: QueueName;
}> {}

export interface QueuesShape {
  /** One `sendBatch` (at most 100 messages and 256 KB, Cloudflare's limits). */
  readonly sendBatch: (
    queue: QueueName,
    messages: readonly MessageSendRequest<unknown>[]
  ) => Effect.Effect<void, QueueSendFailed>;
  /**
   * Sends `bodies` in as many batches as Cloudflare's limits take
   * (`planSendBatches`), one after another. Never fails: answers each body
   * whose batch failed, by index, with the error's message.
   */
  readonly sendInBatches: (
    queue: QueueName,
    bodies: readonly unknown[]
  ) => Effect.Effect<Map<number, string>>;
}

/** The Worker's queue producers: `AI_BACKFILL`, `R2_EVENTS` and the rest. */
export class Queues extends Context.Service<Queues, QueuesShape>()(
  "teak/Queues"
) {
  static readonly make = (env: QueuesEnv): QueuesShape => {
    const sendBatch: QueuesShape["sendBatch"] = (queue, messages) => {
      const binding = env[queue];
      if (!binding) {
        return Effect.fail(
          new QueueSendFailed({
            cause: new Error(`${queue.toLowerCase()}_queue_missing`),
            queue,
          })
        );
      }
      return tryCall({
        try: () => binding.sendBatch(messages),
        catch: (cause) => new QueueSendFailed({ cause, queue }),
      }).pipe(
        Effect.withSpan("Queues.sendBatch", {
          attributes: {
            "queue.messages": messages.length,
            "queue.name": queue,
          },
        })
      );
    };
    return {
      sendBatch,
      sendInBatches: (queue, bodies) =>
        Effect.gen(function* () {
          const failed = new Map<number, string>();
          for (const batch of planSendBatches(bodies)) {
            yield* sendBatch(
              queue,
              batch.map((index) => ({ body: bodies[index] }))
            ).pipe(
              Effect.catch(({ cause }) =>
                Effect.sync(() => {
                  const message =
                    cause instanceof Error ? cause.message : "queue_failed";
                  for (const index of batch) {
                    failed.set(index, message);
                  }
                })
              )
            );
          }
          return failed;
        }),
    };
  };

  /** Built per request, from that request's `env`. */
  static readonly layer = (env: QueuesEnv) =>
    Layer.succeed(Queues, Queues.make(env));
}
