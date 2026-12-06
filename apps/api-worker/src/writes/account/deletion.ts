import type { Doc } from "@teak/convex/_generated/dataModel";
import { WORKOS_USER_ID } from "@teak/convex/shared/workosIds";
import {
  edgeIdentityKeyForToken,
  filesCardKeyPrefix,
  parseFilesKeyPrefix,
} from "@teak/files-protocol";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { requirePolarApi } from "../../billing/polar";
import { COPY_SPECS } from "../../copy/tables";
import { listKeysByStatus, revokeKey } from "../../global/apiKeys";
import {
  accountDeletionStates,
  accountStorageObjects,
  apiIdempotencyKeys,
  billingCustomers,
  inboundEmailSettings,
  users,
  workosConsents,
} from "../../global/schema";
import type { GlobalDb } from "../../reads/context";
import { deleteBackups } from "../../vault/backup";
import {
  cardEmbeddings,
  cards,
  exportJobs,
  fileUploadSessions,
  importJobItems,
  importJobs,
  rateLimits,
  vaultMeta,
} from "../../vault/schema";
import { workosRequest, workosUserPath } from "../../workos/api";
import { cardStorageObjectKeys } from "../cards/deleteCard";
import { convexError, refuse, type WriteContext } from "../context";
import { insertDispatch, queueObjectDeletion } from "../outbox";
import { runWrite, type WriteStores } from "../run";
import { newDocumentId } from "../store";
import {
  type AccountContext,
  type AccountEnv,
  type AccountWrites,
  accountWrite,
} from "./context";

// Account deletion (`accountDeletion.ts`, `accountDeletion/*`,
// `accountDeletionJobs.ts`, `accountDeletionActions.ts`). Convex records the
// deletion in `accountDeletionStates`, marks the owner so sign-in stops, and
// starts the Core Worker's `account-deletion` Workflow, which calls back for
// each stage. On teak-api the deletion lives with the account: the owner's
// vault runs the same stages on its alarm, one after another, with the
// state's `stage`, `failureCode` and `nextAttemptAt` in D1
// `account_deletion_states` as Convex keeps them, and backs off after a
// failure as Convex's retries do. Nothing crosses users, so it needs no
// queue. What leaves teak-api (the stored objects, the account's vectors,
// its PostHog person) is queued in the vault's outbox, which sends it;
// WorkOS and Polar are called directly, as Convex's stages call them.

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

const readState = async (
  db: GlobalDb,
  userId: string
): Promise<StateRow | null> => {
  const rows = await db
    .select()
    .from(accountDeletionStates)
    .where(eq(accountDeletionStates.userId, userId))
    .limit(2);
  if (rows.length > 1) {
    throw new Error("unique() query returned more than one result");
  }
  return rows[0] ?? null;
};

const ownerRows = (
  db: GlobalDb,
  column: "teakUserId" | "workosUserId",
  value: string
) => db.select().from(users).where(eq(users[column], value)).limit(2);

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
const initiate = async (ctx: AccountContext, owner: UserRow) => {
  const existing = await readState(ctx.global, owner.teakUserId);
  if (existing) {
    if (existing.workosUserId !== owner.workosUserId) {
      throw convexError("Account binding unavailable");
    }
    return null;
  }
  const startedAt = ctx.now;
  await ctx.global.batch([
    ctx.global.insert(accountDeletionStates).values({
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
    ctx.global
      .update(users)
      .set({ deletionStartedAt: startedAt })
      .where(
        and(
          eq(users.teakUserId, owner.teakUserId),
          isNull(users.deletionStartedAt)
        )
      ),
  ]);
  await ctx.vault(markVaultDeleting);
  return null;
};

export const DELETION_WRITES: AccountWrites = {
  "accountDeletion:deleteMyAccount": accountWrite(
    z.strictObject({}),
    async (ctx) => {
      const { session, teakUserId } = ctx;
      if (!(session && teakUserId)) {
        // A session whose owner is already being deleted retries in vain:
        // that is a success (`getDeletionRetryPrincipal`).
        if (session?.emailVerified) {
          const rows = await ownerRows(
            ctx.global,
            "workosUserId",
            session.workosUserId
          );
          const [row] = rows;
          if (rows.length === 1 && row) {
            const state = await readState(ctx.global, row.teakUserId);
            if (state && state.workosUserId === session.workosUserId) {
              return null;
            }
          }
        }
        throw refuse("UNAUTHENTICATED", "User must be authenticated");
      }
      const rows = await ownerRows(ctx.global, "teakUserId", teakUserId);
      const [owner] = rows;
      if (rows.length !== 1 || !owner || owner.deletedAt !== null) {
        throw convexError("Account binding unavailable");
      }
      return await initiate(ctx, owner);
    }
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

const vaultWrite = <T>(deps: DeletionDeps, work: (ctx: WriteContext) => T) =>
  runWrite(
    deps.stores,
    {
      env: deps.env,
      global: deps.global,
      now: deps.now(),
      teakUserId: deps.teakUserId,
    },
    work
  );

/** `revokeDeletionKeysPage` and `revokeConsentPage`, then `closeBillingCustomer`. */
const accessAndBilling = async (deps: DeletionDeps) => {
  const { global, teakUserId } = deps;
  for (;;) {
    const keys = await listKeysByStatus(global, teakUserId, "active");
    for (const key of keys) {
      const hash = await revokeKey(global, {
        keyId: key.id,
        now: deps.now(),
        ownerId: teakUserId,
      });
      if (hash) {
        await vaultWrite(deps, (ctx) =>
          insertDispatch(ctx, {
            kind: "purgeEdgeIdentity",
            key: "purgeEdgeIdentity",
            keys: [edgeIdentityKeyForToken(hash)],
          })
        );
      }
    }
    if (!keys.length) {
      break;
    }
  }
  await global
    .update(workosConsents)
    .set({ revokedAt: deps.now() })
    .where(
      and(
        eq(workosConsents.userId, teakUserId),
        isNull(workosConsents.revokedAt)
      )
    );
  const [customer] = await global
    .select()
    .from(billingCustomers)
    .where(eq(billingCustomers.userId, teakUserId))
    .limit(1);
  if (customer) {
    try {
      await requirePolarApi(deps.env).customers.delete({
        id: customer.id,
        anonymize: true,
      });
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode !== 404) {
        throw error;
      }
    }
  }
};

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

/** Every table the account copy fills in the vault, and its rate limits. */
const VAULT_DATA_TABLES = [
  ...COPY_SPECS.filter((spec) => spec.home === "vault").map(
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
const accountData = async (deps: DeletionDeps) => {
  while (await vaultWrite(deps, deleteStoredRows)) {
    // One batch of cards per write.
  }
  await vaultWrite(deps, (ctx) => {
    queueVectorPurge(ctx);
    for (const table of VAULT_DATA_TABLES) {
      ctx.vault.run(sql`DELETE FROM ${table}`);
    }
  });
  const { global, teakUserId } = deps;
  const objects = await global
    .select({ key: accountStorageObjects.key })
    .from(accountStorageObjects)
    .where(eq(accountStorageObjects.userId, teakUserId));
  if (objects.length) {
    await vaultWrite(deps, (ctx) =>
      queueObjectDeletion(
        ctx,
        objects.map((object) => object.key)
      )
    );
  }
  // Unbound, the stage fails and retries rather than leave backups behind.
  if (!deps.env.VAULT_BACKUPS) {
    throw new Error("No backup bucket is bound: the backups can't be deleted");
  }
  await deleteBackups(deps.env.VAULT_BACKUPS, teakUserId);
  await global.batch([
    global
      .delete(accountStorageObjects)
      .where(eq(accountStorageObjects.userId, teakUserId)),
    global
      .delete(apiIdempotencyKeys)
      .where(eq(apiIdempotencyKeys.userId, teakUserId)),
    global
      .delete(inboundEmailSettings)
      .where(eq(inboundEmailSettings.userId, teakUserId)),
  ]);
};

/** `deleteWorkosUser`. */
const workosUser = async (deps: DeletionDeps, state: StateRow) => {
  const id = state.workosUserId;
  if (!id) {
    return;
  }
  if (!WORKOS_USER_ID.test(id)) {
    throw new Error("deletion_workos_user_id_invalid");
  }
  if (!deps.env.WORKOS_API_KEY) {
    throw new Error("deletion_workos_unavailable");
  }
  const response = await workosRequest(deps.env, workosUserPath(id), {
    method: "DELETE",
  });
  if (!(response.ok || response.status === 404)) {
    throw new Error(`deletion_workos_user_${response.status}`);
  }
};

/** `deletePostHogPerson`, queued (src/background/purges.ts sends it). */
const analytics = (deps: DeletionDeps) =>
  vaultWrite(deps, (ctx) =>
    insertDispatch(ctx, {
      kind: "deleteAnalyticsPerson",
      key: "deleteAnalyticsPerson",
      params: { distinctId: ctx.teakUserId },
    })
  );

const runStage = async (deps: DeletionDeps, state: StateRow) => {
  switch (ACCOUNT_DELETION_STAGES[state.stage ?? 0]) {
    case "accessAndBilling":
      return await accessAndBilling(deps);
    case "accountData":
      return await accountData(deps);
    case "workosUser":
      return await workosUser(deps, state);
    case "retainedRecordsAndAnalytics":
      return await analytics(deps);
    default:
      // Stages 1 and 2 are retired; deleting the WorkOS user does their work.
      return;
  }
};

/** `finalize`: the owner row keeps its ID and deletion date, not the name. */
const finalize = async (deps: DeletionDeps, state: StateRow) => {
  const rows = await ownerRows(deps.global, "teakUserId", state.userId);
  const [owner] = rows;
  if (
    rows.length !== 1 ||
    !owner ||
    owner.workosUserId !== state.workosUserId
  ) {
    throw new Error("deletion_binding_changed");
  }
  await deps.global.batch([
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
  ]);
  deps.stores.vault
    .delete(vaultMeta)
    .where(eq(vaultMeta.key, DELETING_KEY))
    .run();
};

/**
 * Runs the account's deletion from where its state stands, stage by stage,
 * until it is done (null) or a stage fails: then the failure is recorded as
 * Convex records it, and the answer is when to try again.
 */
export const continueAccountDeletion = async (
  deps: DeletionDeps
): Promise<number | null> => {
  const stored = await readState(deps.global, deps.teakUserId);
  if (!stored) {
    deps.stores.vault
      .delete(vaultMeta)
      .where(eq(vaultMeta.key, DELETING_KEY))
      .run();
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
    try {
      await runStage(deps, state);
    } catch (error) {
      const failures = (state.failureCode ? 1 : 0) + 1;
      const nextAttemptAt = deps.now() + retryDelayMs(failures);
      await deps.global
        .update(accountDeletionStates)
        .set({
          failureCode: `account_deletion_stage_${stage}_failed`,
          nextAttemptAt,
        })
        .where(eq(accountDeletionStates.id, state.id));
      console.error("account_deletion_retry_required", {
        stage,
        error: error instanceof Error ? error.message : String(error),
      });
      return nextAttemptAt;
    }
    const advanced = {
      stage: stage + 1,
      failureCode: null,
      nextAttemptAt: deps.now() + PROGRESS_GRACE_MS,
    };
    await deps.global
      .update(accountDeletionStates)
      .set(advanced)
      .where(eq(accountDeletionStates.id, state.id));
    state = { ...state, ...advanced };
  }
  await finalize(deps, state);
  return null;
};
