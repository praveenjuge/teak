import type { VaultTasks } from "../writes/taskTypes";
import {
  runTagOperationBatch,
  TAG_OPERATION_BATCH_TASK,
} from "./tagOperations";

// The tags work a write leaves for the vault's alarm (`ctx.later`).
export const TAG_TASKS: VaultTasks = {
  // A tag operation's next pass (`runTagOperationBatch` after 2 s).
  [TAG_OPERATION_BATCH_TASK]: (
    ctx,
    { operationId }: { operationId: string }
  ) => {
    runTagOperationBatch(ctx, operationId);
  },
};
