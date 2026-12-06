import { asc, inArray, min } from "drizzle-orm";
import { registerDispatchKind } from "../background/dispatch";
import { LINK_TASKS } from "../background/links/pasteLinks";
import { UPLOAD_TASKS } from "../background/uploads/registry";
import { vaultTasks } from "../vault/schema";
import { ACCOUNT_TASKS } from "./account/tasks";
import type { WriteContext } from "./context";
import { FOLDER_TASKS } from "./folders/tasks";
import { queueVaultTask, type VaultTaskParams } from "./outbox";
import type { WriteStores } from "./run";
import { TAG_TASKS } from "./tags/tasks";
import type { VaultTasks } from "./taskTypes";

// The vault's delayed work (`ctx.later`): each task is an outbox row of kind
// `vaultTask`, and the dispatcher runs it in the write that claims the row
// (the `task` delivery, src/background/dispatch.ts), so it runs once.

export const VAULT_TASKS: VaultTasks = {
  ...FOLDER_TASKS,
  ...TAG_TASKS,
  ...ACCOUNT_TASKS,
  ...LINK_TASKS,
  ...UPLOAD_TASKS,
};

registerDispatchKind("vaultTask", {
  delivery: "task",
  run: (ctx, row) => {
    const { args, name } = row.params as VaultTaskParams;
    const run = VAULT_TASKS[name];
    if (!run) {
      throw new Error(`unknown vault task ${name}`);
    }
    run(ctx, args);
  },
});

// Tasks recorded in `vault_tasks` before they moved into the outbox: the
// alarm moves each one over, keeping its due time, and the table stays
// empty after.

const LEGACY_TASKS_PER_MOVE = 100;

/** When the oldest task left in `vault_tasks` is due, or null with none. */
export const nextLegacyTaskAt = (
  stores: Pick<WriteStores, "vault">
): number | null =>
  stores.vault
    .select({ at: min(vaultTasks.runAt) })
    .from(vaultTasks)
    .get()?.at ?? null;

/** Moves tasks left in `vault_tasks` into the outbox, in one write. */
export const moveLegacyTasks = (ctx: WriteContext): number => {
  const rows = ctx.vault
    .select()
    .from(vaultTasks)
    .orderBy(asc(vaultTasks.runAt), asc(vaultTasks.id))
    .limit(LEGACY_TASKS_PER_MOVE)
    .all();
  for (const row of rows) {
    queueVaultTask(ctx, row.runAt - ctx.now, row.name, row.args);
  }
  if (rows.length > 0) {
    ctx.vault
      .delete(vaultTasks)
      .where(
        inArray(
          vaultTasks.id,
          rows.map((row) => row.id)
        )
      )
      .run();
  }
  return rows.length;
};
