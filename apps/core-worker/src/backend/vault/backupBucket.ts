import { Context, Effect, Layer, Schedule, Schema } from "effect";
import { tryCall } from "../../boundary/call";

// The vault backups bucket, `VAULT_BACKUPS`, as an Effect service. The
// binding is optional (a self-hosted Teak may not bind one), so every call
// first fails with `NoBackupBucket` when it isn't there.

/** No backup bucket is bound. Its message is what callers have always seen. */
export class NoBackupBucket extends Schema.TaggedError<NoBackupBucket>()(
  "NoBackupBucket",
  { message: Schema.String }
) {}

/** The message `NoBackupBucket` has always carried. */
export const NO_BACKUP_BUCKET = { message: "No backup bucket is bound" };

/** A call on the backup bucket threw or rejected, after any retries. */
export class BackupBucketFailed extends Schema.TaggedError<BackupBucketFailed>()(
  "BackupBucketFailed",
  { cause: Schema.Defect(), key: Schema.String, op: Schema.String }
) {}

export type BackupBucketError = BackupBucketFailed | NoBackupBucket;

export interface StoredBackup {
  bytes: number;
  key: string;
  uploaded: string;
}

export interface BackupBucketShape {
  /** Whether a bucket is bound at all. */
  readonly bound: boolean;
  /** Every object under `prefix`, page by page. */
  readonly list: (
    prefix: string
  ) => Effect.Effect<StoredBackup[], BackupBucketError>;
  /** The object's bytes, or null when there's none. */
  readonly read: (
    key: string
  ) => Effect.Effect<Uint8Array | null, BackupBucketError>;
  /** Deletes `keys`, a thousand to a call. */
  readonly remove: (
    keys: readonly string[]
  ) => Effect.Effect<void, BackupBucketError>;
  /** Stores `bytes` at `key`, retried twice (after 250ms, then 1s). */
  readonly write: (
    key: string,
    bytes: Uint8Array,
    options: R2PutOptions
  ) => Effect.Effect<void, BackupBucketError>;
}

/** Two retries, after 250ms and then 1s: the waits `storeBackup` has used. */
const STORE_RETRY_DELAYS = Schedule.exponential("250 millis", 4);
const STORE_RETRIES = 2;

const DELETE_PAGE = 1000;

export class BackupBucket extends Context.Service<
  BackupBucket,
  BackupBucketShape
>()("teak/backend/vault/BackupBucket") {
  static readonly make = (bucket: R2Bucket | undefined): BackupBucketShape => {
    const call = <A>(
      op: string,
      key: string,
      run: (bucket: R2Bucket) => A | PromiseLike<A>
    ): Effect.Effect<A, BackupBucketError> =>
      bucket
        ? tryCall({
            // A fake bucket answers some calls synchronously.
            try: () => run(bucket),
            catch: (cause) => new BackupBucketFailed({ cause, key, op }),
          })
        : Effect.fail(new NoBackupBucket(NO_BACKUP_BUCKET));
    return BackupBucket.of({
      bound: bucket !== undefined,
      list: Effect.fnUntraced(function* (prefix: string) {
        const backups: StoredBackup[] = [];
        let cursor: string | undefined;
        do {
          const page = yield* call("list", prefix, (b) =>
            b.list({ cursor, prefix })
          );
          for (const object of page.objects) {
            backups.push({
              bytes: object.size,
              key: object.key,
              uploaded: object.uploaded.toISOString(),
            });
          }
          cursor = page.truncated ? page.cursor : undefined;
        } while (cursor);
        return backups;
      }),
      read: Effect.fnUntraced(function* (key: string) {
        const object = yield* call("get", key, (b) => b.get(key));
        if (!object) {
          return null;
        }
        const bytes = yield* call("arrayBuffer", key, () =>
          object.arrayBuffer()
        );
        return new Uint8Array(bytes);
      }),
      remove: (keys) =>
        Effect.forEach(
          Array.from(
            { length: Math.ceil(keys.length / DELETE_PAGE) },
            (_, page) =>
              keys.slice(page * DELETE_PAGE, (page + 1) * DELETE_PAGE)
          ),
          (page) => call("delete", page[0] ?? "", (b) => b.delete([...page])),
          { discard: true }
        ),
      write: (key, bytes, options) =>
        call("put", key, (b) => b.put(key, bytes, options)).pipe(
          Effect.retry({
            schedule: STORE_RETRY_DELAYS,
            times: STORE_RETRIES,
            while: (error) => error._tag === "BackupBucketFailed",
          }),
          Effect.asVoid
        ),
    });
  };

  /** From `env.VAULT_BACKUPS`, which may not be bound. */
  static readonly layer = (bucket: R2Bucket | undefined) =>
    Layer.succeed(BackupBucket, BackupBucket.make(bucket));
}
