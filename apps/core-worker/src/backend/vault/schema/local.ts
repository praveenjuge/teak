import {
  index,
  integer,
  real,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import { flag, json, systemFields, whole } from "../../schema/columns";

// Tables the backend keeps for its own upkeep, outside the table map in
// src/copy/tables.ts.

/**
 * The vault's workflow dispatch outbox: work a write starts outside the
 * vault (a card-processing run, stored objects to delete, an analytics
 * event), recorded in the same transaction as the write. The vault's alarm
 * flushes them (src/background/dispatch.ts).
 */
export const workflowDispatches = sqliteTable(
  "workflow_dispatches",
  {
    ...systemFields(),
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
 * and key, each one row.
 */
export const rateLimits = sqliteTable(
  "rate_limits",
  {
    ...systemFields(),
    name: text("name").notNull(),
    key: text("limit_key"),
    value: real("value").notNull(),
    ts: real("ts").notNull(),
  },
  (t) => [index("rate_limits_name_key").on(t.name, t.key)]
);

/**
 * Work a write leaves for later inside the vault, such as a deleted
 * folder's cleanup once its Undo window closes. The vault's alarm runs each
 * task when it is due, in a write of its own (src/writes/tasks.ts). Nothing
 * here leaves the vault.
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
