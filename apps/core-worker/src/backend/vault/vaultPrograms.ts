import { Cause, Clock, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { tryCall } from "../../boundary/call";
import { accountDeletion, vaultIsDeleting } from "../account/deletion";
import { alarmJobs, nextAlarmJobAt } from "../background/alarm";
import { backgroundContext } from "../background/context";
import { vaultSweeps } from "../background/vaultSweeps";
import { VaultDocs } from "../writes/store";
import {
  BACKUP_FORMAT,
  BACKUP_TASK,
  BACKUP_VERSION,
  type BackupHeader,
  BackupRefused,
  type BackupSummary,
  backupFingerprint,
  backupKey,
  backupPrefix,
  backupStillCurrent,
  type EmbeddingReconcile,
  LAST_BACKUP_KEY,
  parseLastBackup,
  type RestoreSummary,
  readBackup,
  reconcileEmbeddings,
  restoreBackup,
  storeBackup,
  vectorLedger,
  writeBackup,
} from "./backup";
import {
  BackupBucket,
  type BackupBucketError,
  BackupBucketFailed,
  NO_BACKUP_BUCKET,
  NoBackupBucket,
} from "./backupBucket";
import { addMeta, deleteMeta, writeMeta } from "./meta";
import { appliedVaultMigrations, migrateVault } from "./vaultMigrations";
import {
  BackupUploads,
  VaultEnv,
  VaultStorage,
  VaultStorageFailed,
} from "./vaultStorage";

// What `UserVault`'s RPC methods do, as Effects over the vault's services
// (vaultStorage.ts). The object itself only runs them.

export const SEARCH_INDEXES = ["card_search_fts", "card_text_fts"] as const;

const RECOVERY_PENDING_KEY = "recovery_pending";

/**
 * Runs code that isn't on Effect yet. What it throws stays a defect, so it
 * reaches the RPC caller as it was thrown.
 */
export const legacy = <A>(run: () => A | PromiseLike<A>): Effect.Effect<A> =>
  tryCall({ try: run, catch: (cause) => cause }).pipe(Effect.orDie);

/** Migrates the vault and notes when it began; run as the object wakes. */
export const wake = Effect.fn("UserVault.wake")(function* () {
  const { sqlClient } = yield* VaultStorage;
  yield* migrateVault.pipe(
    Effect.provideService(SqlClient.SqlClient, sqlClient),
    // A failed migration fails the wake as Drizzle's migrator threw.
    Effect.orDie
  );
  const now = yield* Clock.currentTimeMillis;
  yield* Effect.sync(() =>
    addMeta({ sql: sqlClient }, "created_at", String(now))
  );
});

/** The account this vault belongs to, once a call has named it. */
export const owner = Effect.gen(function* () {
  const storage = yield* VaultStorage;
  const [row] = yield* storage.rows<{ value: string }>(
    "SELECT value FROM vault_meta WHERE key = 'teak_user_id'"
  );
  return row?.value;
});

/** Notes the vault's account; the first call to name one keeps it. */
export const rememberOwner = Effect.fn("UserVault.rememberOwner")(function* (
  teakUserId: string
) {
  const storage = yield* VaultStorage;
  yield* storage.exec(
    "INSERT INTO vault_meta (key, value) VALUES ('teak_user_id', ?) ON CONFLICT DO NOTHING",
    teakUserId
  );
});

/** Whether the account is being deleted. */
export const deleting = Effect.gen(function* () {
  const storage = yield* VaultStorage;
  return yield* Effect.sync(() => vaultIsDeleting(storage.stores()));
});

/** How many vault migrations have run. */
export const appliedMigrations = Effect.gen(function* () {
  const { sqlClient } = yield* VaultStorage;
  return yield* appliedVaultMigrations.pipe(
    Effect.provideService(SqlClient.SqlClient, sqlClient),
    Effect.orDie
  );
});

const hasCards = Effect.gen(function* () {
  const storage = yield* VaultStorage;
  const [row] = yield* storage.rows<{ found: number }>(
    "SELECT EXISTS (SELECT 1 FROM cards) AS found"
  );
  return row?.found === 1;
});

/** The background context a job or workflow call runs with. */
export const background = Effect.fn("UserVault.background")(function* (
  teakUserId: string
) {
  const storage = yield* VaultStorage;
  const env = yield* VaultEnv;
  return backgroundContext(storage.stores(), env, teakUserId);
});

/**
 * Sets the alarm for the vault's next job or deletion stage, if it is
 * sooner than the one set. `deletionAt` is when the deletion next runs;
 * null when it has ended.
 */
export const armAlarm = Effect.fn("UserVault.armAlarm")(function* (
  deletionAt?: number | null
) {
  const storage = yield* VaultStorage;
  const env = yield* VaultEnv;
  const stores = storage.stores();
  const now = yield* Clock.currentTimeMillis;
  const deletingAt =
    deletionAt !== null && vaultIsDeleting(stores) ? (deletionAt ?? now) : null;
  const jobsAt = (yield* owner)
    ? nextAlarmJobAt({
        docs: new VaultDocs(stores.vault),
        env,
        now,
        vault: stores.vault,
      })
    : null;
  const due = [deletingAt, jobsAt].filter((at): at is number => at !== null);
  if (!due.length) {
    return;
  }
  // At least a second out, so a job that can't progress never spins.
  const next = Math.max(Math.min(...due), now + 1000);
  const current = yield* storage.alarm;
  if (current === null || current > next) {
    yield* storage.setAlarm(next);
  }
});

/**
 * Notes `teakUserId` as the owner, runs `work`, then arms the alarm for
 * whatever the work queued.
 */
export const asOwner = <A, E, R>(
  teakUserId: string | null | undefined,
  work: Effect.Effect<A, E, R>
) =>
  Effect.gen(function* () {
    if (teakUserId) {
      yield* rememberOwner(teakUserId);
    }
    const answer = yield* work;
    yield* armAlarm();
    return answer;
  });

/** Runs every alarm job, then the deletion's next stage while deleting. */
export const alarm = Effect.fn("UserVault.alarm")(function* () {
  const teakUserId = yield* owner;
  if (!teakUserId) {
    return;
  }
  const storage = yield* VaultStorage;
  const env = yield* VaultEnv;
  const bg = yield* background(teakUserId);
  yield* alarmJobs(bg);
  let deletionAt: number | null = null;
  if (yield* deleting) {
    yield* (yield* BackupUploads).settled;
    deletionAt = yield* accountDeletion({
      env,
      global: storage.stores().global,
      now: Date.now,
      stores: storage.stores(),
      teakUserId,
    }).pipe(
      // A D1 failure outside a stage reaches the alarm as D1 threw it.
      Effect.catch((error) => Effect.die(error))
    );
  }
  yield* armAlarm(deletionAt);
});

/**
 * Backs the vault up to the backups bucket; null when there's nothing to,
 * or (unless `always`) when nothing changed since a backup under a week old.
 */
export const backUp = Effect.fn("UserVault.backUp")(function* (
  teakUserId: string,
  options: { always?: boolean } = {}
) {
  const bucket = yield* BackupBucket;
  if (!bucket.bound) {
    return yield* new NoBackupBucket(NO_BACKUP_BUCKET);
  }
  yield* rememberOwner(teakUserId);
  if ((yield* deleting) || !(options.always || (yield* hasCards))) {
    return null;
  }
  const storage = yield* VaultStorage;
  const header: BackupHeader = {
    format: BACKUP_FORMAT,
    migrations: yield* appliedMigrations,
    takenAt: yield* Clock.currentTimeMillis,
    teakUserId: (yield* owner) ?? teakUserId,
    version: BACKUP_VERSION,
  };
  // One moment of the vault: nothing else runs in it while it's read.
  const written = yield* storage.exclusively(
    Effect.gen(function* () {
      const fingerprint = backupFingerprint(storage.sql);
      const [last] = yield* storage.rows<{ value: string }>(
        "SELECT value FROM vault_meta WHERE key = ?",
        LAST_BACKUP_KEY
      );
      if (
        !options.always &&
        backupStillCurrent(
          parseLastBackup(last?.value),
          fingerprint,
          header.takenAt
        )
      ) {
        return null;
      }
      return { ...(yield* writeBackup(storage.sql, header)), fingerprint };
    })
  );
  if (!written) {
    yield* Effect.logInfo("[backup] unchanged since the last one");
    return null;
  }
  const { bytes, fingerprint, rows } = written;
  const key = backupKey(header.teakUserId, header.takenAt);
  yield* (yield* BackupUploads).upload(storeBackup(key, bytes, header));
  yield* storage.exec(
    "INSERT INTO vault_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    LAST_BACKUP_KEY,
    JSON.stringify({ fingerprint, takenAt: header.takenAt })
  );
  return {
    bytes: bytes.length,
    key,
    rows,
    takenAt: header.takenAt,
  } satisfies BackupSummary;
});

/** The sweeps `tasks` names, the nightly backup among them. */
export const runSweeps = Effect.fn("UserVault.runSweeps")(function* (
  teakUserId: string,
  tasks: readonly string[]
) {
  const bg = yield* background(teakUserId);
  const result = yield* vaultSweeps(
    bg,
    tasks.filter((task) => task !== BACKUP_TASK)
  );
  if (tasks.includes(BACKUP_TASK)) {
    yield* backUp(teakUserId).pipe(
      Effect.tap((backup) =>
        backup
          ? Effect.logInfo("[backup] stored").pipe(
              Effect.annotateLogs({
                bytes: backup.bytes,
                tables: Object.keys(backup.rows).length,
              })
            )
          : Effect.void
      ),
      Effect.catchCause((cause) => {
        result.failed.push(BACKUP_TASK);
        const squashed = Cause.squash(cause);
        // A bucket or storage failure logs the binding's own error.
        const error =
          squashed instanceof BackupBucketFailed ||
          squashed instanceof VaultStorageFailed
            ? squashed.cause
            : squashed;
        return Effect.logError("[backup] failed").pipe(
          Effect.annotateLogs({
            error: error instanceof Error ? error.message : String(error),
          })
        );
      })
    );
  }
  return result;
});

/** Why a restore would be refused now, or null. */
export const restoreRefusal = Effect.gen(function* () {
  return (yield* deleting)
    ? "The account is being deleted: restoring would bring its data back"
    : null;
});

/** `run`, with a `BackupRefused` it throws as a failure. */
const refusable = <A>(run: () => A): Effect.Effect<A, BackupRefused> =>
  Effect.try(run).pipe(
    Effect.catch(({ cause }) =>
      cause instanceof BackupRefused ? Effect.fail(cause) : Effect.die(cause)
    )
  );

type Restored = RestoreSummary & { undo: string | null };

/** Replaces the vault's rows with the backup at `key`. */
export const restoreFromBackup = Effect.fn("UserVault.restoreFromBackup")(
  function* (
    teakUserId: string,
    key: string
  ): Effect.fn.Return<
    Restored | { refused: string },
    VaultStorageFailed | BackupBucketError,
    BackupBucket | VaultEnv | VaultStorage
  > {
    const bucket = yield* BackupBucket;
    if (!bucket.bound) {
      return yield* new NoBackupBucket(NO_BACKUP_BUCKET);
    }
    if (!key.startsWith(backupPrefix(teakUserId))) {
      return { refused: "That backup isn't this account's" };
    }
    const refusal = yield* restoreRefusal;
    if (refusal) {
      return { refused: refusal };
    }
    const bytes = yield* bucket.read(key);
    if (!bytes) {
      return { refused: "No such backup" };
    }
    const storage = yield* VaultStorage;
    const restored = yield* Effect.gen(function* () {
      const contents = yield* refusable(() => readBackup(bytes));
      if (contents.header.teakUserId !== teakUserId) {
        return { refused: "That backup isn't this account's" };
      }
      const applied = yield* appliedMigrations;
      if (contents.header.migrations > applied) {
        return {
          refused:
            "The backup is from a newer vault than this one: deploy that version first",
        };
      }
      // Nothing else runs in the vault from the undo bookmark to the end of
      // the restore, so the bookmark undoes exactly the restore.
      return yield* storage.exclusively(
        Effect.gen(function* () {
          const late = yield* restoreRefusal;
          if (late) {
            return { refused: late };
          }
          // Without a bookmark there'd be no undo: this fails before any
          // row changes. Local runs answer a placeholder bookmark.
          const undo = yield* storage.bookmark();
          const now = yield* Clock.currentTimeMillis;
          const summary = yield* refusable(() =>
            restoreBackup(
              storage.sql,
              (fn) => storage.stores().transactionSync(fn),
              bytes,
              contents,
              applied,
              now
            )
          );
          return { ...summary, undo };
        })
      );
    }).pipe(
      Effect.catchIf(
        (error): error is BackupRefused => error instanceof BackupRefused,
        (error) => Effect.succeed({ refused: error.message })
      )
    );
    if ("refused" in restored) {
      return restored;
    }
    yield* armAlarm();
    return restored;
  }
);

/**
 * Restores the vault to `bookmark` when it next starts; the bookmark that
 * undoes it.
 */
export const restoreToBookmark = Effect.fn("UserVault.restoreToBookmark")(
  function* (bookmark: string) {
    const storage = yield* VaultStorage;
    const undo = yield* storage.restoreOnRestart(bookmark);
    // Written after the bookmark, so the restore takes it away: if it is
    // still here after the restart, the restore didn't happen.
    const now = String(yield* Clock.currentTimeMillis);
    yield* Effect.sync(() =>
      writeMeta({ sql: storage.sqlClient }, RECOVERY_PENDING_KEY, now)
    );
    return { undo };
  }
);

/** The vault's embeddings ledger, before a point-in-time recovery. */
export const ledger = Effect.gen(function* () {
  const storage = yield* VaultStorage;
  return yield* Effect.sync(() => vectorLedger(storage.sql));
});

/** After a recovery restart: whether it applied, and the embeddings to fix. */
export const reconcileAfterRecovery = Effect.fn(
  "UserVault.reconcileAfterRecovery"
)(function* (before: ReturnType<typeof vectorLedger>) {
  const storage = yield* VaultStorage;
  const stillPending = yield* Effect.sync(() =>
    deleteMeta({ sql: storage.sqlClient }, RECOVERY_PENDING_KEY)
  );
  if (stillPending) {
    return { applied: false } as const;
  }
  const now = yield* Clock.currentTimeMillis;
  const embeddings: EmbeddingReconcile = yield* storage.transaction(() =>
    reconcileEmbeddings(storage.sql, before, now)
  );
  yield* armAlarm();
  return { applied: true, embeddings } as const;
});

/** The first search index out of step with its table, or null. */
export const checkSearchIndexes = Effect.gen(function* () {
  const storage = yield* VaultStorage;
  for (const index of SEARCH_INDEXES) {
    // `rank` 1 also compares the index with the external content table.
    const failed = yield* storage
      .exec(
        `INSERT INTO ${index}(${index}, rank) VALUES ('integrity-check', 1)`
      )
      .pipe(
        Effect.as(null),
        Effect.catchTag("VaultStorageFailed", (error) =>
          Effect.succeed(`${index}: ${(error.cause as Error).message}`)
        )
      );
    if (failed) {
      return failed;
    }
  }
  return null;
});
