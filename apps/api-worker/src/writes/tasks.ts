import { asc, eq, lte, min } from "drizzle-orm";
import { LINK_TASKS } from "../background/links/pasteLinks";
import { UPLOAD_TASKS } from "../background/uploads/registry";
import type { ReadEnv } from "../reads/context";
import { vaultTasks } from "../vault/schema";
import { ACCOUNT_TASKS } from "./account/tasks";
import { FOLDER_TASKS } from "./folders/tasks";
import { runWrite, type WriteStores } from "./run";
import { TAG_TASKS } from "./tags/tasks";
import type { VaultTasks } from "./taskTypes";

// The vault's delayed work (`ctx.later`, Convex's `runAfter` with a delay):
// each task is a row in `vault_tasks`, and the vault's alarm runs the due
// ones, oldest first, each in a write of its own. A task that throws is
// logged and dropped, as Convex drops a scheduled mutation that fails.

export const VAULT_TASKS: VaultTasks = {
  ...FOLDER_TASKS,
  ...TAG_TASKS,
  ...ACCOUNT_TASKS,
  ...LINK_TASKS,
  ...UPLOAD_TASKS,
};

/** How many due tasks one alarm runs before it re-arms. */
const TASKS_PER_ALARM = 50;

/** When the next task is due, or null with none waiting. */
export const nextTaskAt = (stores: Pick<WriteStores, "vault">): number | null =>
  stores.vault
    .select({ at: min(vaultTasks.runAt) })
    .from(vaultTasks)
    .get()?.at ?? null;

/**
 * Runs the tasks due at `now` for the vault's owner. Answers when the next
 * one is due, or null with none left.
 */
export const runDueTasks = async (
  stores: WriteStores,
  env: ReadEnv,
  teakUserId: string,
  now: number = Date.now()
): Promise<number | null> => {
  const due = stores.vault
    .select()
    .from(vaultTasks)
    .where(lte(vaultTasks.runAt, now))
    .orderBy(asc(vaultTasks.runAt), asc(vaultTasks.id))
    .limit(TASKS_PER_ALARM)
    .all();
  for (const task of due) {
    const run = VAULT_TASKS[task.name];
    try {
      await runWrite(
        stores,
        { env, global: stores.global, now, teakUserId },
        (ctx) => {
          stores.vault
            .delete(vaultTasks)
            .where(eq(vaultTasks.id, task.id))
            .run();
          run?.(ctx, task.args);
        }
      );
    } catch (error) {
      console.error("[vault] task failed", {
        task: task.name,
        error: error instanceof Error ? error.message : String(error),
      });
      stores.vault.delete(vaultTasks).where(eq(vaultTasks.id, task.id)).run();
    }
    if (!run) {
      console.error("[vault] unknown task", { task: task.name });
    }
  }
  return nextTaskAt(stores);
};
