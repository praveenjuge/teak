import type { Doc } from "@teak/api/appApi/model";
import {
  filesCardKeyPrefix,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import { WORKOS_USER_ID } from "@teak/shared/workosIds";
import { Effect, Schema } from "effect";
import { asGlobalFailure } from "../../services/globalDatabase";
import { causeMessage, runRejectingAsThrown } from "../background/causeMessage";
import { polarCall } from "../billing/polar";
import { cardStorageObjectKeys } from "../cards/deleteCard";
import { DOCUMENT_TABLES } from "../documents/tables";
import { listKeysByStatus, revokeKey } from "../global/apiKeys";
import type { GlobalDb } from "../reads/context";
import { deleteAccountBackups } from "../vault/backup";
import { BackupBucket } from "../vault/backupBucket";
import { clearLocale } from "../vault/locale";
import { addMeta, deleteMeta, readMeta } from "../vault/meta";
import { cards, importJobs, rateLimits } from "../vault/schema";
import { claimVaultSetup } from "../vault/setup";
import { sql } from "../vault/sqlExpr";
import { vaultExec, vaultRows } from "../vault/vaultSql";
import { ignoreNotFound, workosCall } from "../workos/client";
import { appError, refuse, type WriteContext } from "../writes/context";
import { insertDispatch, queueObjectDeletion } from "../writes/outbox";
import { type VaultWork, vaultWrite, type WriteStores } from "../writes/run";
import { newDocumentId } from "../writes/store";
import {
  type AccountContext,
  type AccountEnv,
  type AccountWrites,
  accountWrite,
} from "./context";

// Account deletion. The deletion lives with the account: it marks the owner so
// sign-in stops, and the owner's vault runs the stages on its alarm, one after
// another, with the state's `stage`, `failureCode` and `nextAttemptAt` in D1
// `account_deletion_states`, backing off after a failure. Nothing crosses
// users, so it needs no queue. What leaves the backend (the stored objects, the
// account's vectors, its PostHog person) is queued in the vault's outbox, which
// sends it; WorkOS and Polar are called directly.

interface StateRow {
  failureCode: string | null;
  id: string;
  nextAttemptAt: number | null;
  stage: number | null;
  userId: string;
  workosUserId: string | null;
}

interface UserRow {
  deletedAt: number | null;
  id: string;
  identityOrigin: string | null;
  teakUserId: string;
  workosUserId: string | null;
}

export const ACCOUNT_DELETION_STAGES = [
  "accessAndBilling",
  "retiredProviderSessions",
  "retiredAuthorizedApps",
  "accountData",
  "workosUser",
  "retainedRecordsAndAnalytics",
] as const;
const STAGES_DONE = ACCOUNT_DELETION_STAGES.length;
const PROGRESS_GRACE_MS = 60_000;
const RETRY_BASE_MS = 5 * 60 * 1000;
const RETRY_MAX_MS = 6 * 60 * 60 * 1000;

export const retryDelayMs = (failures: number) =>
  Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, failures - 1));

const DELETING_KEY = "account_deletion";

const readState = (db: GlobalDb, userId: string) =>
  asGlobalFailure(
    db.sql<StateRow>`SELECT id, user_id AS "userId", workos_user_id AS "workosUserId", stage, failure_code AS "failureCode", next_attempt_at AS "nextAttemptAt" FROM account_deletion_states WHERE user_id = ${userId} LIMIT 2`
  ).pipe(
    Effect.flatMap((rows) =>
      rows.length > 1
        ? Effect.die(new Error("unique() query returned more than one result"))
        : Effect.succeed(rows[0] ?? null)
    )
  );

const ownerRows = (
  db: GlobalDb,
  column: "teakUserId" | "workosUserId",
  value: string
) =>
  asGlobalFailure(
    db.sql<UserRow>`SELECT id, teak_user_id AS "teakUserId", workos_user_id AS "workosUserId", identity_origin AS "identityOrigin", deleted_at AS "deletedAt" FROM users WHERE ${db.sql(column === "teakUserId" ? "teak_user_id" : "workos_user_id")} = ${value} LIMIT 2`
  );

export const vaultIsDeleting = Effect.fnUntraced(function* (
  stores: Pick<WriteStores, "vault">
) {
  return (yield* readMeta(stores.vault, DELETING_KEY)) !== undefined;
});

const markVaultDeleting = (ctx: WriteContext) =>
  addMeta(ctx.vault, DELETING_KEY, String(ctx.now));

const initiate = Effect.fn("accountDeletion.initiate")(function* (
  ctx: AccountContext,
  owner: UserRow
) {
  const existing = yield* readState(ctx.global, owner.teakUserId);
  if (existing) {
    if (existing.workosUserId !== owner.workosUserId) {
      return yield* Effect.fail(appError("Account binding unavailable"));
    }
    return null;
  }
  const startedAt = ctx.now;
  const d1 = ctx.global.sql;
  yield* asGlobalFailure(
    d1.batch([
      d1`INSERT INTO account_deletion_states ${d1.insert({
        id: newDocumentId(),
        creation_time: startedAt,
        user_id: owner.teakUserId,
        started_at: startedAt,
        initiation_provider: "workos",
        workos_user_id: owner.workosUserId,
        stage: 0,
        generation: 1,
        next_attempt_at: startedAt + PROGRESS_GRACE_MS,
      })}`,
      d1`UPDATE users SET deletion_started_at = ${startedAt} WHERE teak_user_id = ${owner.teakUserId} AND deletion_started_at IS NULL`,
    ])
  );
  yield* ctx.writing(markVaultDeleting);
  return null;
});

/**
 * A session whose owner is already being deleted retries in vain: that is a
 * success (`getDeletionRetryPrincipal`).
 */
const alreadyDeleting = Effect.fnUntraced(function* (ctx: AccountContext) {
  const { session } = ctx;
  if (!session?.emailVerified) {
    return false;
  }
  const rows = yield* ownerRows(
    ctx.global,
    "workosUserId",
    session.workosUserId
  );
  const [row] = rows;
  if (!(rows.length === 1 && row)) {
    return false;
  }
  const state = yield* readState(ctx.global, row.teakUserId);
  return Boolean(state && state.workosUserId === session.workosUserId);
});

export const DELETION_WRITES: AccountWrites = {
  "accountDeletion:deleteMyAccount": accountWrite(
    Schema.Struct({}),
    Effect.fn("accountDeletion.request")(function* (ctx) {
      const { session, teakUserId } = ctx;
      if (!(session && teakUserId)) {
        if (yield* alreadyDeleting(ctx)) {
          return null;
        }
        return yield* Effect.fail(
          refuse("UNAUTHENTICATED", "User must be authenticated")
        );
      }
      const rows = yield* ownerRows(ctx.global, "teakUserId", teakUserId);
      const [owner] = rows;
      if (rows.length !== 1 || !owner || owner.deletedAt !== null) {
        return yield* Effect.fail(appError("Account binding unavailable"));
      }
      return yield* initiate(ctx, owner);
    })
  ),
};

export interface DeletionDeps {
  env: AccountEnv;
  global: GlobalDb;
  now: () => number;
  stores: WriteStores;
  teakUserId: string;
}

/** A stage refused to go on; the deletion retries it later. */
export class DeletionStageRefused extends Schema.TaggedError<DeletionStageRefused>()(
  "DeletionStageRefused",
  { message: Schema.String }
) {}

const deletionWrite = <A, E>(deps: DeletionDeps, work: VaultWork<A, E>) =>
  Effect.suspend(() =>
    vaultWrite(
      deps.stores,
      {
        env: deps.env,
        global: deps.global,
        now: deps.now(),
        teakUserId: deps.teakUserId,
      },
      work
    )
  );

const accessAndBilling = Effect.fn("accountDeletion.accessAndBilling")(
  function* (deps: DeletionDeps) {
    const { global, teakUserId } = deps;
    while (true) {
      const keys = yield* listKeysByStatus(global, teakUserId, "active");
      for (const key of keys) {
        yield* revokeKey(global, {
          keyId: key.id,
          now: deps.now(),
          ownerId: teakUserId,
        });
      }
      if (!keys.length) {
        break;
      }
    }
    const d1 = global.sql;
    yield* asGlobalFailure(
      d1`UPDATE workos_consents SET revoked_at = ${deps.now()} WHERE user_id = ${teakUserId} AND revoked_at IS NULL`
    );
    const [customer] = yield* asGlobalFailure(
      d1<{
        id: string;
      }>`SELECT id FROM billing_customers WHERE user_id = ${teakUserId} LIMIT 1`
    );
    if (customer) {
      yield* polarCall(deps.env, (api) =>
        api.customers.delete(customer.id, { anonymize: true })
      ).pipe(
        Effect.catchIf(
          (failed) =>
            (failed.cause as { statusCode?: number }).statusCode === 404,
          () => Effect.void
        )
      );
    }
  }
);

const CARD_BATCH = 200;

const deleteStoredRows = Effect.fnUntraced(function* (
  ctx: WriteContext
): Effect.fn.Return<boolean> {
  const cardDocs = yield* ctx.docs.all<Doc<"cards">>(
    cards,
    ctx.docs.sql`LIMIT ${CARD_BATCH}`
  );
  if (cardDocs.length) {
    for (const card of cardDocs) {
      yield* queueObjectDeletion(ctx, cardStorageObjectKeys(card));
      yield* ctx.docs.delete(cards, card._id);
    }
    return true;
  }
  const userPrefix = filesCardKeyPrefix(
    parseFilesKeyPrefix(ctx.env.R2_KEY_PREFIX),
    ctx.teakUserId
  );
  const imports = yield* ctx.docs.all<Doc<"importJobs">>(importJobs);
  for (const job of imports) {
    yield* queueObjectDeletion(ctx, [
      job.sourceKey,
      job.reportKey,
      ...Array.from(
        { length: job.stagedItems?.parts ?? 0 },
        (_, index) =>
          `${userPrefix}/imports/${job._id}/staged/${index + 1}.json`
      ),
    ]);
  }
  const items = yield* vaultRows<{ key: string | null }>(
    ctx.vault.sql<{
      key: string | null;
    }>`SELECT extracted_file_key AS "key" FROM import_job_items`
  );
  yield* queueObjectDeletion(
    ctx,
    items.map((item) => item.key ?? undefined)
  );
  const exports = yield* vaultRows<{ key: string | null }>(
    ctx.vault.sql<{
      key: string | null;
    }>`SELECT artifact_key AS "key" FROM export_jobs`
  );
  yield* queueObjectDeletion(
    ctx,
    exports.flatMap(({ key }) =>
      key ? [key, `${key}.checkpoint.json`, `${key}.result.json`] : []
    )
  );
  const uploads = yield* vaultRows<{ key: string }>(
    ctx.vault.sql<{
      key: string;
    }>`SELECT source_key AS "key" FROM file_upload_sessions`
  );
  yield* queueObjectDeletion(
    ctx,
    uploads.map((upload) => upload.key)
  );
  return false;
});

const VAULT_DATA_TABLES = [
  ...DOCUMENT_TABLES.filter((spec) => spec.home === "vault").map(
    (spec) => spec.table
  ),
  rateLimits,
];

const PURGE_IDS_PER_ROW = 500;

const queueVectorPurge = Effect.fnUntraced(function* (ctx: WriteContext) {
  const byShard = new Map<number, string[]>();
  for (const row of yield* vaultRows<{ cardId: string; shard: number | null }>(
    ctx.vault.sql<{
      cardId: string;
      shard: number | null;
    }>`SELECT card_id AS "cardId", shard FROM card_embeddings`
  )) {
    if (row.shard !== null) {
      byShard.set(row.shard, [...(byShard.get(row.shard) ?? []), row.cardId]);
    }
  }
  for (const [shard, ids] of byShard) {
    for (let start = 0; start < ids.length; start += PURGE_IDS_PER_ROW) {
      yield* insertDispatch(ctx, {
        kind: "purgeUserVectors",
        key: "purgeUserVectors",
        params: { ids: ids.slice(start, start + PURGE_IDS_PER_ROW), shard },
      });
    }
  }
});

/**
 * The account's data: the vault emptied (its stored objects and vectors
 * queued for deletion), its backups deleted, then its D1 rows other than the
 * owner's own and the deletion's state.
 */
const accountData = Effect.fn("accountDeletion.accountData")(function* (
  deps: DeletionDeps
) {
  while (yield* deletionWrite(deps, deleteStoredRows)) {
    // One batch of cards per write.
  }
  yield* deletionWrite(
    deps,
    Effect.fnUntraced(function* (ctx) {
      yield* queueVectorPurge(ctx);
      for (const table of VAULT_DATA_TABLES) {
        yield* vaultExec(ctx.vault, sql`DELETE FROM ${table}`);
      }
      yield* claimVaultSetup(ctx.vault);
      yield* clearLocale(ctx.vault);
    })
  );
  const { global, teakUserId } = deps;
  const d1 = global.sql;
  const objects = yield* asGlobalFailure(
    d1<{
      key: string;
    }>`SELECT key FROM account_storage_objects WHERE user_id = ${teakUserId}`
  );
  if (objects.length) {
    yield* deletionWrite(deps, (ctx) =>
      queueObjectDeletion(
        ctx,
        objects.map((object) => object.key)
      )
    );
  }
  // Unbound, the stage fails and retries rather than leave backups behind.
  if (!deps.env.VAULT_BACKUPS) {
    return yield* new DeletionStageRefused({
      message: "No backup bucket is bound: the backups can't be deleted",
    });
  }
  yield* deleteAccountBackups(teakUserId).pipe(
    Effect.provide(BackupBucket.layer(deps.env.VAULT_BACKUPS))
  );
  yield* asGlobalFailure(
    d1.batch([
      d1`DELETE FROM account_storage_objects WHERE user_id = ${teakUserId}`,
      d1`DELETE FROM api_idempotency_keys WHERE user_id = ${teakUserId}`,
      d1`DELETE FROM inbound_email_settings WHERE user_id = ${teakUserId}`,
    ])
  );
});

const workosUser = Effect.fn("accountDeletion.workosUser")(function* (
  deps: DeletionDeps,
  state: StateRow
) {
  const id = state.workosUserId;
  if (!id) {
    return;
  }
  if (!WORKOS_USER_ID.test(id)) {
    return yield* new DeletionStageRefused({
      message: "deletion_workos_user_id_invalid",
    });
  }
  if (!deps.env.WORKOS_API_KEY) {
    return yield* new DeletionStageRefused({
      message: "deletion_workos_unavailable",
    });
  }
  yield* ignoreNotFound(
    workosCall(deps.env, (client) => client.userManagement.deleteUser(id))
  );
});

const analytics = (deps: DeletionDeps) =>
  deletionWrite(deps, (ctx) =>
    insertDispatch(ctx, {
      kind: "deleteAnalyticsPerson",
      key: "deleteAnalyticsPerson",
      params: { distinctId: ctx.teakUserId },
    })
  );

const runStage = (
  deps: DeletionDeps,
  state: StateRow
): Effect.Effect<void, unknown> => {
  switch (ACCOUNT_DELETION_STAGES[state.stage ?? 0]) {
    case "accessAndBilling":
      return accessAndBilling(deps);
    case "accountData":
      return accountData(deps);
    case "workosUser":
      return workosUser(deps, state);
    case "retainedRecordsAndAnalytics":
      return Effect.asVoid(analytics(deps));
    default:
      // Stages 1 and 2 are retired; deleting the WorkOS user does their work.
      return Effect.void;
  }
};

const finalize = Effect.fn("accountDeletion.finalize")(function* (
  deps: DeletionDeps,
  state: StateRow
) {
  const rows = yield* ownerRows(deps.global, "teakUserId", state.userId);
  const [owner] = rows;
  if (
    rows.length !== 1 ||
    !owner ||
    owner.workosUserId !== state.workosUserId
  ) {
    return yield* new DeletionStageRefused({
      message: "deletion_binding_changed",
    });
  }
  const d1 = deps.global.sql;
  yield* asGlobalFailure(
    d1.batch([
      d1`UPDATE users SET ${d1.update({
        ...(owner.identityOrigin === "workos"
          ? {}
          : { email: "", email_verified: 0 }),
        name: null,
        deleted_at: owner.deletedAt ?? deps.now(),
      })} WHERE id = ${owner.id}`,
      d1`DELETE FROM account_deletion_states WHERE id = ${state.id}`,
    ])
  );
  yield* deleteMeta(deps.stores.vault, DELETING_KEY);
});

export const accountDeletion = Effect.fn("accountDeletion")(function* (
  deps: DeletionDeps
) {
  const stored = yield* readState(deps.global, deps.teakUserId);
  if (!stored) {
    yield* deleteMeta(deps.stores.vault, DELETING_KEY);
    return null;
  }
  let state: StateRow = stored;
  if (
    state.nextAttemptAt &&
    state.failureCode &&
    state.nextAttemptAt > deps.now()
  ) {
    return state.nextAttemptAt;
  }
  while ((state.stage ?? 0) < STAGES_DONE) {
    const stage = state.stage ?? 0;
    const failed = yield* runStage(deps, state).pipe(
      Effect.as(null),
      Effect.catchCause((cause) => Effect.succeed(cause))
    );
    if (failed) {
      const failures = (state.failureCode ? 1 : 0) + 1;
      const nextAttemptAt = deps.now() + retryDelayMs(failures);
      const { id } = state;
      yield* asGlobalFailure(
        deps.global
          .sql`UPDATE account_deletion_states SET failure_code = ${`account_deletion_stage_${stage}_failed`}, next_attempt_at = ${nextAttemptAt} WHERE id = ${id}`
      );
      yield* Effect.logError("account_deletion_retry_required").pipe(
        Effect.annotateLogs({ error: causeMessage(failed), stage })
      );
      return nextAttemptAt;
    }
    const advanced = {
      stage: stage + 1,
      failureCode: null,
      nextAttemptAt: deps.now() + PROGRESS_GRACE_MS,
    };
    const { id } = state;
    yield* asGlobalFailure(
      deps.global
        .sql`UPDATE account_deletion_states SET stage = ${advanced.stage}, failure_code = NULL, next_attempt_at = ${advanced.nextAttemptAt} WHERE id = ${id}`
    );
    state = { ...state, ...advanced };
  }
  yield* finalize(deps, state);
  return null;
});

/**
 * `accountDeletion` as a Promise: it rejects as D1 threw, or with a
 * refusal outside any stage.
 */
export const continueAccountDeletion = (
  deps: DeletionDeps
): Promise<number | null> => runRejectingAsThrown(accountDeletion(deps));
