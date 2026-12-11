import {
  filesCardKeyPrefix,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import type { Doc } from "@teak/shared/model";
import { WORKOS_USER_ID } from "@teak/shared/workosIds";
import { and, eq, isNull, sql } from "drizzle-orm";
import { Effect, Schema } from "effect";
import { onGlobal } from "../../services/globalDatabase";
import { causeMessage, runRejectingAsThrown } from "../background/causeMessage";
import { polarCall } from "../billing/polar";
import { cardStorageObjectKeys } from "../cards/deleteCard";
import { DOCUMENT_TABLES } from "../documents/tables";
import { listKeysByStatus, revokeKey } from "../global/apiKeys";
import {
  accountDeletionStates,
  accountStorageObjects,
  apiIdempotencyKeys,
  billingCustomers,
  inboundEmailSettings,
  users,
  workosConsents,
} from "../global/schema";
import type { GlobalDb } from "../reads/context";
import { deleteAccountBackups } from "../vault/backup";
import { BackupBucket } from "../vault/backupBucket";
import { clearLocale } from "../vault/locale";
import {
  cardEmbeddings,
  cards,
  exportJobs,
  fileUploadSessions,
  importJobItems,
  importJobs,
  rateLimits,
  vaultMeta,
} from "../vault/schema";
import { claimVaultSetup } from "../vault/setup";
import { ignoreNotFound, workosCall } from "../workos/client";
import { appError, refuse, type WriteContext } from "../writes/context";
import { insertDispatch, queueObjectDeletion } from "../writes/outbox";
import { vaultWrite, type WriteStores } from "../writes/run";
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

type StateRow = typeof accountDeletionStates.$inferSelect;
type UserRow = typeof users.$inferSelect;

/** `ACCOUNT_DELETION_STAGES`: a state's `stage` is its index here. */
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

/** `accountDeletionRetryDelayMs`. */
export const retryDelayMs = (failures: number) =>
  Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, failures - 1));

/** The vault meta key that says a deletion runs here. */
const DELETING_KEY = "account_deletion";

const readState = (db: GlobalDb, userId: string) =>
  onGlobal(db, async (global): Promise<StateRow | null> => {
    const rows = await global
      .select()
      .from(accountDeletionStates)
      .where(eq(accountDeletionStates.userId, userId))
      .limit(2);
    if (rows.length > 1) {
      throw new Error("unique() query returned more than one result");
    }
    return rows[0] ?? null;
  });

const ownerRows = (
  db: GlobalDb,
  column: "teakUserId" | "workosUserId",
  value: string
) =>
  onGlobal(db, (global) =>
    global.select().from(users).where(eq(users[column], value)).limit(2)
  );

/** Whether a deletion runs in this vault (the alarm asks). */
export const vaultIsDeleting = (stores: Pick<WriteStores, "vault">) =>
  Boolean(
    stores.vault
      .select({ value: vaultMeta.value })
      .from(vaultMeta)
      .where(eq(vaultMeta.key, DELETING_KEY))
      .get()
  );

const markVaultDeleting = (ctx: WriteContext) =>
  ctx.vault
    .insert(vaultMeta)
    .values({ key: DELETING_KEY, value: String(ctx.now) })
    .onConflictDoNothing()
    .run();

/** `initiateAccountDeletion`. */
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
  yield* ctx.d1((db) =>
    db.batch([
      db.insert(accountDeletionStates).values({
        id: newDocumentId(),
        creationTime: startedAt,
        userId: owner.teakUserId,
        startedAt,
        initiationProvider: "workos",
        workosUserId: owner.workosUserId,
        stage: 0,
        generation: 1,
        nextAttemptAt: startedAt + PROGRESS_GRACE_MS,
      }),
      // `markOwnerDeleting`: sign-in reads only the owner's row.
      db
        .update(users)
        .set({ deletionStartedAt: startedAt })
        .where(
          and(
            eq(users.teakUserId, owner.teakUserId),
            isNull(users.deletionStartedAt)
          )
        ),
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

// The stages -----------------------------------------------------------------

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

/** A call that isn't on Effect yet (D1, Polar, WorkOS), failing as it threw. */
const attempt = <A>(run: () => PromiseLike<A>) =>
  Effect.tryPromise({
    try: () => Promise.resolve().then(run),
    catch: (cause): unknown => cause,
  });

const deletionWrite = <T>(deps: DeletionDeps, work: (ctx: WriteContext) => T) =>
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

/** `revokeDeletionKeysPage` and `revokeConsentPage`, then `closeBillingCustomer`. */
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
    yield* attempt(() =>
      global
        .update(workosConsents)
        .set({ revokedAt: deps.now() })
        .where(
          and(
            eq(workosConsents.userId, teakUserId),
            isNull(workosConsents.revokedAt)
          )
        )
    );
    const [customer] = yield* attempt(() =>
      global
        .select()
        .from(billingCustomers)
        .where(eq(billingCustomers.userId, teakUserId))
        .limit(1)
    );
    if (customer) {
      yield* polarCall(deps.env, (api) =>
        api.customers.delete(customer.id, { anonymize: true })
      ).pipe(
        // Already gone is done.
        Effect.catchIf(
          (failed) =>
            (failed.cause as { statusCode?: number }).statusCode === 404,
          () => Effect.void
        )
      );
    }
  }
);

/** Cards one vault write deletes, each with its stored objects queued. */
const CARD_BATCH = 200;

/**
 * One batch of the account's cards and jobs: their stored objects are
 * queued for deletion in the same write that deletes their rows. Answers
 * whether any was left.
 */
const deleteStoredRows = (ctx: WriteContext): boolean => {
  const cardDocs = ctx.docs.decode<Doc<"cards">>(
    cards,
    ctx.docs.select(cards).limit(CARD_BATCH).values()
  );
  if (cardDocs.length) {
    for (const card of cardDocs) {
      queueObjectDeletion(ctx, cardStorageObjectKeys(card));
      ctx.docs.delete(cards, card._id);
    }
    return true;
  }
  const userPrefix = filesCardKeyPrefix(
    parseFilesKeyPrefix(ctx.env.R2_KEY_PREFIX),
    ctx.teakUserId
  );
  const imports = ctx.docs.decode<Doc<"importJobs">>(
    importJobs,
    ctx.docs.select(importJobs).values()
  );
  for (const job of imports) {
    queueObjectDeletion(ctx, [
      job.sourceKey,
      job.reportKey,
      ...Array.from(
        { length: job.stagedItems?.parts ?? 0 },
        (_, index) =>
          `${userPrefix}/imports/${job._id}/staged/${index + 1}.json`
      ),
    ]);
  }
  const items = ctx.vault
    .select({ key: importJobItems.extractedFileKey })
    .from(importJobItems)
    .all();
  queueObjectDeletion(
    ctx,
    items.map((item) => item.key ?? undefined)
  );
  const exports = ctx.vault
    .select({ key: exportJobs.artifactKey })
    .from(exportJobs)
    .all();
  queueObjectDeletion(
    ctx,
    exports.flatMap(({ key }) =>
      key ? [key, `${key}.checkpoint.json`, `${key}.result.json`] : []
    )
  );
  const uploads = ctx.vault
    .select({ key: fileUploadSessions.sourceKey })
    .from(fileUploadSessions)
    .all();
  queueObjectDeletion(
    ctx,
    uploads.map((upload) => upload.key)
  );
  return false;
};

/** Every vault table that holds the account's documents, and its rate limits. */
const VAULT_DATA_TABLES = [
  ...DOCUMENT_TABLES.filter((spec) => spec.home === "vault").map(
    (spec) => spec.table
  ),
  rateLimits,
];

/** How many vector IDs one purge row carries. */
const PURGE_IDS_PER_ROW = 500;

/**
 * `purgeVectors`: every vector the ledger knows, by shard, queued for
 * deletion before the ledger goes with the rest of the vault
 * (src/background/purges.ts sends them).
 */
const queueVectorPurge = (ctx: WriteContext) => {
  const byShard = new Map<number, string[]>();
  for (const row of ctx.vault
    .select({ cardId: cardEmbeddings.cardId, shard: cardEmbeddings.shard })
    .from(cardEmbeddings)
    .all()) {
    if (row.shard !== null) {
      byShard.set(row.shard, [...(byShard.get(row.shard) ?? []), row.cardId]);
    }
  }
  for (const [shard, ids] of byShard) {
    for (let start = 0; start < ids.length; start += PURGE_IDS_PER_ROW) {
      insertDispatch(ctx, {
        kind: "purgeUserVectors",
        key: "purgeUserVectors",
        params: { ids: ids.slice(start, start + PURGE_IDS_PER_ROW), shard },
      });
    }
  }
};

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
  yield* deletionWrite(deps, (ctx) => {
    queueVectorPurge(ctx);
    for (const table of VAULT_DATA_TABLES) {
      ctx.vault.run(sql`DELETE FROM ${table}`);
    }
    claimVaultSetup(ctx.vault);
    clearLocale(ctx.vault);
  });
  const { global, teakUserId } = deps;
  const objects = yield* attempt(() =>
    global
      .select({ key: accountStorageObjects.key })
      .from(accountStorageObjects)
      .where(eq(accountStorageObjects.userId, teakUserId))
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
  yield* attempt(() =>
    global.batch([
      global
        .delete(accountStorageObjects)
        .where(eq(accountStorageObjects.userId, teakUserId)),
      global
        .delete(apiIdempotencyKeys)
        .where(eq(apiIdempotencyKeys.userId, teakUserId)),
      global
        .delete(inboundEmailSettings)
        .where(eq(inboundEmailSettings.userId, teakUserId)),
    ])
  );
});

/** `deleteWorkosUser`. */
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

/** `deletePostHogPerson`, queued (src/background/purges.ts sends it). */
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

/** `finalize`: the owner row keeps its ID and deletion date, not the name. */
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
  yield* attempt(() =>
    deps.global.batch([
      deps.global
        .update(users)
        .set({
          ...(owner.identityOrigin === "workos"
            ? {}
            : { email: "", emailVerified: false }),
          name: null,
          deletedAt: owner.deletedAt ?? deps.now(),
        })
        .where(eq(users.id, owner.id)),
      deps.global
        .delete(accountDeletionStates)
        .where(eq(accountDeletionStates.id, state.id)),
    ])
  );
  yield* Effect.sync(() =>
    deps.stores.vault
      .delete(vaultMeta)
      .where(eq(vaultMeta.key, DELETING_KEY))
      .run()
  );
});

/**
 * Runs the account's deletion from where its state stands, stage by stage,
 * until it is done (null) or a stage fails: then the failure is recorded,
 * and the answer is when to try again.
 */
export const accountDeletion = Effect.fn("accountDeletion")(function* (
  deps: DeletionDeps
) {
  const stored = yield* readState(deps.global, deps.teakUserId);
  if (!stored) {
    yield* Effect.sync(() =>
      deps.stores.vault
        .delete(vaultMeta)
        .where(eq(vaultMeta.key, DELETING_KEY))
        .run()
    );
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
      yield* attempt(() =>
        deps.global
          .update(accountDeletionStates)
          .set({
            failureCode: `account_deletion_stage_${stage}_failed`,
            nextAttemptAt,
          })
          .where(eq(accountDeletionStates.id, id))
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
    yield* attempt(() =>
      deps.global
        .update(accountDeletionStates)
        .set(advanced)
        .where(eq(accountDeletionStates.id, id))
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
