import type { UploadMultipleFilesResultItem } from "@teak/shared";
import { Effect, Fiber, Queue, Stream, SubscriptionRef } from "effect";
import { capBatchForQueue } from "./fileDrop";

export interface UploadQueueSnapshot {
  isUploading: boolean;
  queueSize: number;
}

export interface UploadQueueHandlers {
  onFinish: (
    results: UploadMultipleFilesResultItem[],
    skippedCount: number
  ) => void;
  /** The files taken into the queue, before any uploads. */
  onQueued?: (files: File[]) => void;
  onSkipped: (skippedCount: number) => void;
  onStart: () => void;
  upload: (files: File[]) => Effect.Effect<UploadMultipleFilesResultItem[]>;
}

interface QueueState extends UploadQueueSnapshot {
  skippedCount: number;
}

/**
 * The global drop zone's upload queue. Dropped files wait in an Effect
 * `Queue`; one drain fiber takes everything waiting as a batch, uploads it,
 * and takes again until the queue is empty, then reports once. What the
 * page shows (uploading, files left) lives in a `SubscriptionRef`, whose
 * changes reach `subscribe`rs (React's `useSyncExternalStore`).
 */
export function createUploadQueue(
  maxFiles: number,
  handlers: () => UploadQueueHandlers
) {
  const files = Effect.runSync(Queue.unbounded<File>());
  const state = Effect.runSync(
    SubscriptionRef.make<QueueState>({
      isUploading: false,
      queueSize: 0,
      skippedCount: 0,
    })
  );
  let snapshot: UploadQueueSnapshot = { isUploading: false, queueSize: 0 };
  const update = (f: (current: QueueState) => QueueState) =>
    Effect.runSync(SubscriptionRef.update(state, f));

  const uploadWaiting = (
    done: UploadMultipleFilesResultItem[]
  ): Effect.Effect<UploadMultipleFilesResultItem[]> =>
    Effect.gen(function* () {
      const batch = Array.from(yield* Queue.clear(files));
      if (batch.length === 0) {
        return done;
      }
      const results = yield* Effect.suspend(() => handlers().upload(batch));
      yield* SubscriptionRef.update(state, (current) => ({
        ...current,
        queueSize: current.queueSize - batch.length,
      }));
      return yield* uploadWaiting(done.concat(results));
    });

  const drain = Effect.gen(function* () {
    yield* Effect.sync(() => handlers().onStart());
    const results = yield* uploadWaiting([]);
    if (results.length > 0) {
      const { skippedCount } = yield* SubscriptionRef.get(state);
      handlers().onFinish(results, skippedCount);
    }
  }).pipe(
    Effect.ensuring(
      Effect.gen(function* () {
        const waiting = yield* Queue.size(files);
        yield* SubscriptionRef.set(state, {
          isUploading: false,
          queueSize: waiting,
          skippedCount: 0,
        });
      })
    ),
    Effect.withSpan("upload.queue")
  );

  return {
    enqueue(dropped: File[]): Promise<void> | undefined {
      if (dropped.length === 0) {
        return;
      }
      const current = SubscriptionRef.getUnsafe(state);
      const { accepted, rejectedCount } = capBatchForQueue(
        dropped,
        current.queueSize,
        maxFiles
      );
      if (accepted.length === 0) {
        if (current.isUploading) {
          update((now) => ({
            ...now,
            skippedCount: now.skippedCount + rejectedCount,
          }));
        } else {
          handlers().onSkipped(current.skippedCount + rejectedCount);
          update((now) => ({ ...now, skippedCount: 0 }));
        }
        return;
      }
      handlers().onQueued?.(accepted);
      Queue.offerAllUnsafe(files, accepted);
      update((now) => ({
        isUploading: true,
        queueSize: now.queueSize + accepted.length,
        skippedCount: now.skippedCount + rejectedCount,
      }));
      return current.isUploading ? undefined : Effect.runPromise(drain);
    },
    getSnapshot: (): UploadQueueSnapshot => {
      const { isUploading, queueSize } = SubscriptionRef.getUnsafe(state);
      if (
        snapshot.isUploading !== isUploading ||
        snapshot.queueSize !== queueSize
      ) {
        snapshot = { isUploading, queueSize };
      }
      return snapshot;
    },
    subscribe(listener: () => void) {
      const fiber = Effect.runFork(
        Stream.runForEach(
          SubscriptionRef.changes(state).pipe(Stream.drop(1)),
          () => Effect.sync(listener)
        )
      );
      return () => {
        Effect.runFork(Fiber.interrupt(fiber));
      };
    },
  };
}
