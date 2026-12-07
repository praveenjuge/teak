import { registerDispatchKind } from "../background/dispatch";
import { LINK_TASKS } from "../background/links/pasteLinks";
import { UPLOAD_TASKS } from "../background/uploads/registry";
import { ACCOUNT_TASKS } from "./account/tasks";
import { FOLDER_TASKS } from "./folders/tasks";
import type { VaultTaskParams } from "./outbox";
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
