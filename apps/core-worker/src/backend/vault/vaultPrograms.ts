import { Cause, Clock, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { accountDeletion } from "../account/deletion";
import {
  forgetAccountFacts,
  refreshAccountFacts,
  vaultIsDeleting,
} from "../account/facts";
import { alarmJobs, nextAlarmJobAt } from "../background/alarm";
import { backgroundContext } from "../background/context";
import { vaultSweeps } from "../background/vaultSweeps";
import { VaultDocs } from "../writes/store";
import {
  BACKUP_FORMAT,
  BACKUP_TASK,
  BACKUP_VERSION,
  type BackupHeader,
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

export const SEARCH_INDEXES = ["card_search_fts", "card_text_fts"] as const;

const RECOVERY_PENDING_KEY = "recovery_pending";

export const wake = Effect.fn("UserVault.wake")(function* () {
  const { sqlClient } = yield* VaultStorage;
  yield* migrateVault.pipe(
    Effect.provideService(SqlClient.SqlClient, sqlClient),
    // A failed migration fails the wake as Drizzle's migrator threw.
    Effect.orDie
  );
  const now = yield* Clock.currentTimeMillis;
  yield* addMeta({ sql: sqlClient }, "created_at", String(now));
});

export const owner = Effect.gen(function* () {
  const storage = yield* VaultStorage;
  const [row] = yield* storage.rows<{ value: string }>(
    "SELECT value FROM vault_meta WHERE key = 'teak_user_id'"
  );
  return row?.value;
});

export const rememberOwner = Effect.fn("UserVault.rememberOwner")(function* (
  teakUserId: string
) {
  const storage = yield* VaultStorage;
  yield* storage.exec(
    "INSERT INTO vault_meta (key, value) VALUES ('teak_user_id', ?) ON CONFLICT DO NOTHING",
    teakUserId
  );
});

export const deleting = Effect.gen(function* () {
  const storage = yield* VaultStorage;
  return yield* vaultIsDeleting(storage.stores().vault);
});

export const refreshAccount = Effect.fn("UserVault.refreshAccount")(function* (
  teakUserId: string
) {
  const { global, vault } = (yield* VaultStorage).stores();
  yield* refreshAccountFacts(vault, {
    env: yield* VaultEnv,
    global,
    now: yield* Clock.currentTimeMillis,
    teakUserId,
  }).pipe(
    // Callers see D1's own error, as they do from a write.
    Effect.catch((failed) => Effect.die(failed.cause))
  );
});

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

export const background = Effect.fn("UserVault.background")(function* (
  teakUserId: string
) {
  const storage = yield* VaultStorage;
  const env = yield* VaultEnv;
  return backgroundContext(storage.stores(), env, teakUserId);
});

// How long a job that didn't progress waits before the alarm tries it again.
const ALARM_RETRY_MS = 1000;

/**
 * Wakes the vault for its next due job. Work a write just queued is due now
 * and wakes it at once, so a saved card's processing starts right away. The
 * alarm re-arming itself, and a write that finds work long overdue, wait
 * `ALARM_RETRY_MS`, so a job that can't progress never spins.
 */
export const armAlarm = Effect.fn("UserVault.armAlarm")(function* (
  deletionAt?: number | null,
  afterRun = false
) {
  const storage = yield* VaultStorage;
  const env = yield* VaultEnv;
  const stores = storage.stores();
  const now = yield* Clock.currentTimeMillis;
  const deletingAt =
    deletionAt !== null && (yield* vaultIsDeleting(stores.vault))
      ? (deletionAt ?? now)
      : null;
  const jobsAt = (yield* owner)
    ? yield* nextAlarmJobAt({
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
  const dueAt = Math.min(...due);
  const retrying = afterRun || dueAt < now - ALARM_RETRY_MS;
  const next = Math.max(dueAt, retrying ? now + ALARM_RETRY_MS : now);
  const current = yield* storage.alarm;
  if (current === null || current > next) {
    yield* storage.setAlarm(next);
  }
});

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
  yield* armAlarm(deletionAt, true);
});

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

type Restored = RestoreSummary & { undo: string | null };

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
      const contents = yield* Effect.fromResult(readBackup(bytes));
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
      return yield* storage.exclusively(
        Effect.gen(function* () {
          const late = yield* restoreRefusal;
          if (late) {
            return { refused: late };
          }
          const undo = yield* storage.bookmark();
          const now = yield* Clock.currentTimeMillis;
          const summary = yield* restoreBackup(
            storage.sql,
            (fn) => storage.stores().transactionSync(fn),
            bytes,
            contents,
            applied,
            now
          );
          return { ...summary, undo };
        })
      );
    }).pipe(
      Effect.catchTag("BackupRefused", (error) =>
        Effect.succeed({ refused: error.message })
      )
    );
    if ("refused" in restored) {
      return restored;
    }
    yield* armAlarm();
    return restored;
  }
);

export const restoreToBookmark = Effect.fn("UserVault.restoreToBookmark")(
  function* (bookmark: string) {
    const storage = yield* VaultStorage;
    const undo = yield* storage.restoreOnRestart(bookmark);
    const now = String(yield* Clock.currentTimeMillis);
    yield* writeMeta({ sql: storage.sqlClient }, RECOVERY_PENDING_KEY, now);
    return { undo };
  }
);

export const ledger = Effect.gen(function* () {
  const storage = yield* VaultStorage;
  return yield* Effect.sync(() => vectorLedger(storage.sql));
});

export const reconcileAfterRecovery = Effect.fn(
  "UserVault.reconcileAfterRecovery"
)(function* (before: ReturnType<typeof vectorLedger>) {
  const storage = yield* VaultStorage;
  const stillPending = yield* deleteMeta(
    { sql: storage.sqlClient },
    RECOVERY_PENDING_KEY
  );
  if (stillPending) {
    return { applied: false } as const;
  }
  const now = yield* Clock.currentTimeMillis;
  // The plan went back in time with the vault; D1's didn't.
  yield* forgetAccountFacts({ sql: storage.sqlClient });
  const embeddings: EmbeddingReconcile = yield* storage.transaction(() =>
    reconcileEmbeddings(storage.sql, before, now)
  );
  yield* armAlarm();
  return { applied: true, embeddings } as const;
});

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
