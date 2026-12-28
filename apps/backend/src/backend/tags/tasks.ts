import { Effect } from "effect";
import type { VaultTasks } from "../writes/taskTypes";
import {
  runTagOperationBatch,
  TAG_OPERATION_BATCH_TASK,
} from "./tagOperations";

export const TAG_TASKS: VaultTasks = {
  [TAG_OPERATION_BATCH_TASK]: Effect.fnUntraced(function* (
    ctx,
    { operationId }: { operationId: string }
  ) {
    yield* runTagOperationBatch(ctx, operationId);
  }),
};
