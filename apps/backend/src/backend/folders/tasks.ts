import type { VaultTasks } from "../writes/taskTypes";
import { DELETE_FOLDER_TASK, deleteFolderBatch } from "./folders";

export const FOLDER_TASKS: VaultTasks = {
  [DELETE_FOLDER_TASK]: (
    ctx,
    { folderId, deletingAt }: { deletingAt: number; folderId: string }
  ) => deleteFolderBatch(ctx, folderId, deletingAt),
};
