import {
  index,
  integer,
  real,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import { convexSystemFields, flag, json, whole } from "../../schema/columns";

// Tables teak-api keeps for itself, with no Convex table to copy from.

/**
 * The vault's workflow dispatch outbox: work a write starts outside the
 * vault (a card-processing run, stored objects to delete, an analytics
 * event), recorded in the same transaction as the write, as Convex's
 * `workflowDispatches` records it (`workflowDispatch/outbox.ts`). Rows keep
 * Convex's shape so the dispatcher ports unchanged; nothing sends them until
 * phase 13 flushes the outbox on the vault's alarm. Convex's own outbox is
 * never copied (`NOT_COPIED` in `packages/convex/accountCopy.ts`).
 */
export const workflowDispatches = sqliteTable(
  "workflow_dispatches",
  {
    ...convexSystemFields(),
    kind: text("kind").notNull(),
    key: text("key").notNull(),
    instanceId: text("instance_id"),
    params: json("params"),
    keys: json<string[]>("object_keys"),
    state: text("state").notNull(),
    notBefore: whole("not_before").notNull(),
    createdAt: whole("created_at").notNull(),
    sentAt: whole("sent_at"),
    finishedAt: whole("finished_at"),
    attempts: whole("attempts"),
    cardId: text("card_id"),
    rev: whole("rev"),
    reset: flag("reset"),
    error: text("error"),
    lastReconciledAt: whole("last_reconciled_at"),
  },
  (t) => [
    index("workflow_dispatches_state_not_before").on(t.state, t.notBefore),
    index("workflow_dispatches_key_created").on(t.key, t.createdAt),
    index("workflow_dispatches_instance").on(t.instanceId),
  ]
);

/**
 * Rate limits on writes (`shared/rateLimits.ts`): one token bucket per limit
 * and key, as Convex's rate limiter component keeps them. Convex spreads a
 * busy limit over shards to avoid write conflicts; a vault has none, so each
 * bucket is one row. The component's rows stay in Convex: a moved account
 * starts with full buckets.
 */
export const rateLimits = sqliteTable(
  "rate_limits",
  {
    ...convexSystemFields(),
    name: text("name").notNull(),
    key: text("limit_key"),
    value: real("value").notNull(),
    ts: real("ts").notNull(),
  },
  (t) => [index("rate_limits_name_key").on(t.name, t.key)]
);

/**
 * Work a write leaves for later inside the vault: Convex's
 * `ctx.scheduler.runAfter(delay, ...)` with a delay, such as a deleted
 * folder's cleanup once its Undo window closes. The vault's alarm runs each
 * task when it is due, in a write of its own (src/writes/tasks.ts). Nothing
 * here leaves the vault, and nothing copies it.
 */
export const vaultTasks = sqliteTable(
  "vault_tasks",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** The task's name in `VAULT_TASKS`. */
    name: text("name").notNull(),
    /** Its arguments, as JSON. */
    args: text("args", { mode: "json" }).notNull(),
    runAt: integer("run_at").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("vault_tasks_run_at").on(t.runAt)]
);
