import type { VaultTasks } from "../writes/taskTypes";
import { DELETE_FOLDER_TASK, deleteFolderBatch } from "./folders";

// The folders work a write leaves for the vault's alarm (`ctx.later`).
export const FOLDER_TASKS: VaultTasks = {
  /** Detaches a deleted folder's cards once Undo's window has passed. */
  [DELETE_FOLDER_TASK]: (
    ctx,
    { folderId, deletingAt }: { deletingAt: number; folderId: string }
  ) => deleteFolderBatch(ctx, folderId, deletingAt),
};
