import { Cause, Effect, Exit } from "effect";

// A queue consumer's boundary. Each message (or group of messages settled
// together) runs as one Effect, and its Exit decides the platform's answer:
// success acks, a typed failure asks the consumer what to do, and a defect
// retries on the queue's own schedule (and its dead-letter queue after the
// last try). No consumer calls `ack` or `retry` itself.

/** What a failed message gets. */
export type QueueVerdict =
  | { readonly _tag: "Ack" }
  | { readonly _tag: "Retry"; readonly delaySeconds?: number };

export const QueueVerdict = {
  /** Done with it: the failure is final, or someone else's to retry. */
  ack: { _tag: "Ack" } as QueueVerdict,
  /** Again later: after `delaySeconds`, or on the queue's schedule. */
  retry: (delaySeconds?: number): QueueVerdict =>
    delaySeconds === undefined
      ? { _tag: "Retry" }
      : { _tag: "Retry", delaySeconds },
};

const apply = (verdict: QueueVerdict, message: Message<unknown>): void => {
  if (verdict._tag === "Ack") {
    message.ack();
  } else if (verdict.delaySeconds === undefined) {
    message.retry();
  } else {
    message.retry({ delaySeconds: verdict.delaySeconds });
  }
};

/**
 * Runs `effect` for `messages` and settles them all by its Exit: acked when
 * it succeeds, `onFailure`'s verdict for a typed failure, retried on the
 * queue's schedule for a defect (logged first). Never fails.
 */
export const settleMessages = <E, R>(
  messages: readonly Message<unknown>[],
  effect: Effect.Effect<void, E, R>,
  onFailure: (error: E) => Effect.Effect<QueueVerdict, never, R>
): Effect.Effect<void, never, R> =>
  Effect.exit(effect).pipe(
    Effect.flatMap((exit) => {
      if (Exit.isSuccess(exit)) {
        return Effect.succeed(QueueVerdict.ack);
      }
      const failure = Cause.findErrorOption(exit.cause);
      if (failure._tag === "Some") {
        return onFailure(failure.value);
      }
      return Effect.logError("[queues] message failed", exit.cause).pipe(
        Effect.as(QueueVerdict.retry())
      );
    }),
    Effect.flatMap((verdict) =>
      Effect.sync(() => {
        for (const message of messages) {
          apply(verdict, message);
        }
      })
    )
  );

export interface ConsumeOptions<Body, E, R> {
  /** At most this many messages at once; 1 takes them in order. */
  readonly concurrency: number;
  /** The verdict for a message whose Effect failed with `error`. */
  readonly onFailure: (
    error: E,
    message: Message<Body>
  ) => Effect.Effect<QueueVerdict, never, R>;
}

/**
 * A queue consumer's boundary: runs `handle` for each message of `batch`
 * and settles each by its own Exit ({@link settleMessages}).
 */
export const consumeMessages = <Body, E, R>(
  messages: readonly Message<Body>[],
  handle: (message: Message<Body>) => Effect.Effect<void, E, R>,
  { concurrency, onFailure }: ConsumeOptions<Body, E, R>
): Effect.Effect<void, never, R> =>
  Effect.forEach(
    messages,
    (message) =>
      settleMessages([message], handle(message), (error) =>
        onFailure(error, message)
      ),
    { concurrency, discard: true }
  );
