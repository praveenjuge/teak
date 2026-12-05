import {
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { convexSystemFields, flag, json, whole } from "../schema/columns";

// D1 `teak-global`: tables a request reads before it knows whose vault to
// open, or that a job sweeps across users. Rows keep their Convex IDs as
// opaque text keys, and new rows get the same shape. `src/copy/tables.ts`
// says where each Convex table lives and why.

/** Convex `users`: a Teak user ID and the WorkOS identity behind it. */
export const users = sqliteTable(
  "users",
  {
    ...convexSystemFields(),
    teakUserId: text("teak_user_id").notNull(),
    identityOrigin: text("identity_origin"),
    email: text("email").notNull(),
    emailVerified: flag("email_verified").notNull(),
    workosUserId: text("workos_user_id"),
    workosDeletedAt: whole("workos_deleted_at"),
    name: text("name"),
    deletionStartedAt: whole("deletion_started_at"),
    deletedAt: whole("deleted_at"),
    // Convex's marker that the account left it; teak-api never reads it.
    movedToCloudflareAt: whole("moved_to_cloudflare_at"),
  },
  (t) => [
    index("users_teak_user_id").on(t.teakUserId),
    index("users_workos_user_id").on(t.workosUserId),
    index("users_email").on(t.email),
  ]
);

/** Convex `workosConsents`: OAuth clients a user let in, through Connect. */
export const workosConsents = sqliteTable(
  "workos_consents",
  {
    ...convexSystemFields(),
    consentId: text("consent_id").notNull(),
    userId: text("user_id").notNull(),
    workosUserId: text("workos_user_id").notNull(),
    clientId: text("client_id").notNull(),
    firstSeenAt: whole("first_seen_at").notNull(),
    lastSeenAt: whole("last_seen_at").notNull(),
    revokedAt: whole("revoked_at"),
    disconnectCompletedAt: whole("disconnect_completed_at"),
  },
  (t) => [
    index("workos_consents_consent_id").on(t.consentId),
    index("workos_consents_workos_user_client_disconnected").on(
      t.workosUserId,
      t.clientId,
      t.disconnectCompletedAt
    ),
    index("workos_consents_user_first_seen").on(t.userId, t.firstSeenAt),
  ]
);

/** Convex `apiIdempotencyKeys`: replayable responses for `Idempotency-Key`. */
export const apiIdempotencyKeys = sqliteTable(
  "api_idempotency_keys",
  {
    id: text("id").primaryKey(),
    creationTime: real("creation_time").notNull(),
    userId: text("user_id").notNull(),
    keyHash: text("key_hash").notNull(),
    method: text("method").notNull(),
    path: text("path").notNull(),
    requestHash: text("request_hash").notNull(),
    state: text("state", { enum: ["pending", "completed"] }).notNull(),
    leaseToken: text("lease_token"),
    responseStatus: integer("response_status").notNull(),
    // Convex's `v.any()`: any value, `null` stored as the JSON text `null`.
    responseBody: text("response_body", { mode: "json" }).notNull(),
    expiresAt: integer("expires_at").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("api_idempotency_keys_user_key_hash").on(
      table.userId,
      table.keyHash
    ),
    index("api_idempotency_keys_expires_at").on(table.expiresAt),
  ]
);

/** Convex `accountDeletionStates`: an account deletion's progress. */
export const accountDeletionStates = sqliteTable(
  "account_deletion_states",
  {
    ...convexSystemFields(),
    userId: text("user_id").notNull(),
    startedAt: whole("started_at").notNull(),
    initiationProvider: text("initiation_provider"),
    workosUserId: text("workos_user_id"),
    stage: whole("stage"),
    localConsentCursor: text("local_consent_cursor"),
    writerTable: text("writer_table"),
    writerCursor: text("writer_cursor"),
    writersPrepared: flag("writers_prepared"),
    storageProgress: json("storage_progress"),
    workflowId: text("workflow_id"),
    generation: whole("generation"),
    nextAttemptAt: whole("next_attempt_at"),
    failureCode: text("failure_code"),
  },
  (t) => [
    index("account_deletion_states_user").on(t.userId),
    index("account_deletion_states_next_attempt").on(t.nextAttemptAt),
  ]
);

/**
 * Convex `accountStorageObjects`: R2 objects an account owns outside its
 * cards. The Core Worker asks who owns a key, so it is looked up by key.
 */
export const accountStorageObjects = sqliteTable(
  "account_storage_objects",
  {
    ...convexSystemFields(),
    userId: text("user_id").notNull(),
    key: text("key").notNull(),
    exportJobId: text("export_job_id"),
  },
  (t) => [
    index("account_storage_objects_user_key").on(t.userId, t.key),
    index("account_storage_objects_key").on(t.key),
  ]
);

/**
 * Convex `inboundEmailSettings`: whether mail from an account's sign-in
 * address to save@ becomes cards, checked before the sender's vault opens.
 */
export const inboundEmailSettings = sqliteTable(
  "inbound_email_settings",
  {
    ...convexSystemFields(),
    userId: text("user_id").notNull(),
    enabled: flag("enabled").notNull(),
    createdAt: whole("created_at").notNull(),
    updatedAt: whole("updated_at").notNull(),
    lastReceivedAt: whole("last_received_at"),
  },
  (t) => [index("inbound_email_settings_user").on(t.userId)]
);

// Billing: the Polar component's tables. Its queries return rows without
// `_id` or `_creationTime`, so they are keyed by Polar's own IDs. A field
// Polar sends as optional and nullable is JSON, which keeps the two apart.

/** Polar component `customers`: a Teak user's Polar customer. */
export const billingCustomers = sqliteTable(
  "billing_customers",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    metadata: json("metadata"),
  },
  (t) => [index("billing_customers_user").on(t.userId)]
);

/** Polar component `subscriptions`. */
export const billingSubscriptions = sqliteTable(
  "billing_subscriptions",
  {
    id: text("id").primaryKey(),
    customerId: text("customer_id").notNull(),
    createdAt: text("created_at").notNull(),
    modifiedAt: text("modified_at"),
    amount: real("amount"),
    currency: text("currency"),
    recurringInterval: text("recurring_interval"),
    status: text("status").notNull(),
    currentPeriodStart: text("current_period_start").notNull(),
    currentPeriodEnd: text("current_period_end"),
    cancelAtPeriodEnd: flag("cancel_at_period_end").notNull(),
    startedAt: text("started_at"),
    endedAt: text("ended_at"),
    productId: text("product_id").notNull(),
    priceId: text("price_id"),
    checkoutId: text("checkout_id"),
    metadata: json("metadata").notNull(),
    customerCancellationReason: json("customer_cancellation_reason"),
    customerCancellationComment: json("customer_cancellation_comment"),
    discountId: json("discount_id"),
    canceledAt: json("canceled_at"),
    endsAt: json("ends_at"),
    recurringIntervalCount: whole("recurring_interval_count"),
    trialStart: json("trial_start"),
    trialEnd: json("trial_end"),
    seats: json("seats"),
    customFieldData: json("custom_field_data"),
  },
  (t) => [
    index("billing_subscriptions_customer").on(t.customerId),
    index("billing_subscriptions_customer_status").on(t.customerId, t.status),
    index("billing_subscriptions_customer_ended").on(t.customerId, t.endedAt),
  ]
);

/**
 * Polar component `products`: Polar's catalog, not anyone's data. Filled
 * from Polar by the billing port (phase 12), as Convex's product sync does.
 */
export const billingProducts = sqliteTable(
  "billing_products",
  {
    id: text("id").primaryKey(),
    createdAt: text("created_at").notNull(),
    modifiedAt: text("modified_at"),
    name: text("name").notNull(),
    description: text("description"),
    recurringInterval: json("recurring_interval"),
    isRecurring: flag("is_recurring").notNull(),
    isArchived: flag("is_archived").notNull(),
    organizationId: text("organization_id").notNull(),
    metadata: json("metadata"),
    prices: json("prices").notNull(),
    benefits: json("benefits"),
    medias: json("medias").notNull(),
    trialInterval: json("trial_interval"),
    trialIntervalCount: json("trial_interval_count"),
    recurringIntervalCount: json("recurring_interval_count"),
  },
  (t) => [index("billing_products_archived").on(t.isArchived)]
);

/**
 * The API keys component's `apiKeys`. Its queries never return a key's
 * hash, so the copy can't fill this table; the API keys port (phase 12)
 * copies the hashes.
 */
export const apiKeys = sqliteTable(
  "api_keys",
  {
    ...convexSystemFields(),
    hash: text("hash").notNull(),
    lookupPrefix: text("lookup_prefix").notNull(),
    keyPrefix: text("key_prefix").notNull(),
    type: text("type").notNull(),
    env: text("env").notNull(),
    ownerId: text("owner_id").notNull(),
    name: text("name").notNull(),
    scopes: json<string[]>("scopes").notNull(),
    tags: json<string[]>("tags").notNull(),
    status: text("status").notNull(),
    metadata: json("metadata"),
    remaining: whole("remaining"),
    expiresAt: whole("expires_at"),
    gracePeriodEnd: whole("grace_period_end"),
    rotatedFromId: text("rotated_from_id"),
    lastUsedAt: whole("last_used_at"),
    revokedAt: whole("revoked_at"),
  },
  (t) => [
    index("api_keys_lookup_prefix").on(t.lookupPrefix),
    index("api_keys_owner_status").on(t.ownerId, t.status),
    index("api_keys_owner_env_status").on(t.ownerId, t.env, t.status),
    // The edge routes a `/v1` call by its key's owner (src/router).
    index("api_keys_hash").on(t.hash),
  ]
);

// Shadow reads (src/shadow): while teak-api runs dark, the edge proxy hands
// it the reads of the accounts it shadows, with Convex's answers, and these
// tables keep what teak-api found. Not Convex tables; nothing copies them.

/** A shadowed account: when its copy ran and when it last wrote. */
export const shadowAccounts = sqliteTable("shadow_accounts", {
  teakUserId: text("teak_user_id").primaryKey(),
  /** The newest write the edge saw from the account. */
  lastWriteAt: whole("last_write_at"),
  /** When the latest copy started: the vault holds Convex as of then. */
  copyStartedAt: whole("copy_started_at"),
  /** When that copy ended, null while it runs. */
  copyFinishedAt: whole("copy_finished_at"),
  /** Whether that copy's check found every table equal. */
  copyOk: flag("copy_ok"),
  copyError: text("copy_error"),
});

/**
 * One shadowed read. `outcome` is `match`; `differs`, an unexplained
 * difference; `stale`, a difference while the copy was behind (the account
 * wrote after it started, or it was running); `skipped`, a read teak-api
 * can't repeat (a Convex cursor, no copy yet); or `error`, teak-api failed.
 */
export const shadowReads = sqliteTable(
  "shadow_reads",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    at: whole("at").notNull(),
    teakUserId: text("teak_user_id").notNull(),
    /** The `/v1` operation ID or the app function's name. */
    route: text("route").notNull(),
    method: text("method").notNull(),
    path: text("path").notNull(),
    outcome: text("outcome", {
      enum: ["match", "differs", "stale", "skipped", "error"],
    }).notNull(),
    reason: text("reason"),
    convexStatus: whole("convex_status").notNull(),
    teakApiStatus: whole("teak_api_status"),
    teakApiMs: whole("teak_api_ms"),
    differences: json("differences"),
    copyStartedAt: whole("copy_started_at"),
    lastWriteAt: whole("last_write_at"),
  },
  (t) => [
    index("shadow_reads_at").on(t.at),
    index("shadow_reads_outcome_at").on(t.outcome, t.at),
    index("shadow_reads_route_at").on(t.route, t.at),
    index("shadow_reads_user_at").on(t.teakUserId, t.at),
  ]
);

/**
 * One cross-user sweep a Cron Trigger started (src/background/sweeps.ts):
 * which tasks it fans out, how many accounts' messages it queued, and how
 * many the queue's consumer has finished. teak-api's own: never copied.
 */
export const sweepRuns = sqliteTable(
  "sweep_runs",
  {
    id: text("id").primaryKey(),
    /** The tasks every account runs, as JSON text. */
    tasks: text("tasks", { mode: "json" }).$type<string[]>().notNull(),
    startedAt: whole("started_at").notNull(),
    /** Accounts queued; set once every message is sent. */
    enqueued: whole("enqueued").notNull(),
    done: whole("done").notNull(),
    failed: whole("failed").notNull(),
    finishedAt: whole("finished_at"),
  },
  (table) => [index("sweep_runs_started").on(table.startedAt)]
);

// The account router (src/router): which backend serves each account while
// Teak moves off Convex, and what each move did. teak-api's own tables:
// never copied, and never pruned by a copy.

/**
 * One account's backend: `convex` until it moves, `moving` while the move
 * job copies it (the edge refuses its writes), then `cloudflare`, when its
 * vault here is the source of truth. An account with no row is new, and goes
 * where `NEW_ACCOUNT_BACKEND` says.
 */
export const accounts = sqliteTable(
  "accounts",
  {
    teakUserId: text("teak_user_id").primaryKey(),
    workosUserId: text("workos_user_id"),
    backend: text("backend", {
      enum: ["convex", "moving", "cloudflare"],
    }).notNull(),
    /** The move that holds the account while it is `moving`. */
    moveId: text("move_id"),
    createdAt: whole("created_at").notNull(),
    updatedAt: whole("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("accounts_workos_user").on(t.workosUserId),
    index("accounts_backend").on(t.backend),
  ]
);

/** One run of the move job for one account (src/router/move.ts). */
export const accountMoves = sqliteTable(
  "account_moves",
  {
    id: text("id").primaryKey(),
    teakUserId: text("teak_user_id").notNull(),
    startedAt: whole("started_at").notNull(),
    /** Last step finished, so a stuck move can be told from a running one. */
    heartbeatAt: whole("heartbeat_at").notNull(),
    finishedAt: whole("finished_at"),
    /** `running`, then `moved`, `rolled_back` or `failed` (after the commit). */
    outcome: text("outcome", {
      enum: ["running", "moved", "rolled_back", "failed"],
    }).notNull(),
    error: text("error"),
  },
  (t) => [index("account_moves_user_started").on(t.teakUserId, t.startedAt)]
);

/** Each step a move ran, in order, with what it found. */
export const accountMoveSteps = sqliteTable(
  "account_move_steps",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    moveId: text("move_id").notNull(),
    step: text("step").notNull(),
    outcome: text("outcome", { enum: ["ok", "failed", "skipped"] }).notNull(),
    detail: json("detail"),
    at: whole("at").notNull(),
  },
  (t) => [index("account_move_steps_move").on(t.moveId, t.id)]
);
