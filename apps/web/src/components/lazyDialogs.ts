import { Effect } from "effect";
import { onDemand } from "../lib/lazyWithPreload";

export const CardFoldersDialog = onDemand(
  Effect.map(
    Effect.tryPromise(() => import("./folders/CardFoldersDialog")),
    (module) => module.CardFoldersDialog
  )
);

export const ConfirmDialog = onDemand(
  Effect.map(
    Effect.tryPromise(() => import("./ui/confirm-dialog")),
    (module) => module.ConfirmDialog
  )
);

export const EditLinkDialog = onDemand(
  Effect.map(
    Effect.tryPromise(() => import("./cards/EditLinkDialog")),
    (module) => module.EditLinkDialog
  )
);

export const FolderNameDialog = onDemand(
  Effect.map(
    Effect.tryPromise(() => import("./folders/FolderNameDialog")),
    (module) => module.FolderNameDialog
  )
);

export const FocusEditor = onDemand(
  Effect.map(
    Effect.tryPromise(() => import("./text-editor/FocusEditor")),
    (module) => module.FocusEditor
  )
);

export const TagManagementModal = onDemand(
  Effect.map(
    Effect.tryPromise(() => import("./tags/TagManagementModal")),
    (module) => module.TagManagementModal
  )
);
