import { ACCOUNT_TASKS } from "../account/tasks";
import { registerDispatchKind } from "../background/dispatch";
import { LINK_TASKS } from "../background/links/pasteLinks";
import { FOLDER_TASKS } from "../folders/tasks";
import { TAG_TASKS } from "../tags/tasks";
import { UPLOAD_TASKS } from "../uploads/registry";
import type { VaultTaskParams } from "./outbox";
import type { VaultTasks } from "./taskTypes";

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
