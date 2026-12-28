import type { FolderColor } from "@teak/shared/cards/folders";
import { FOLDER_COLORS } from "@teak/shared/cards/folders";
import { Effect, Layer, Schema } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Command from "effect/ui/Command";
import { toast } from "@/components/ui/toast";
import { UNDO_TOAST_DURATION_MS } from "@/constants/toast";
import { addCardsToFolder } from "@/lib/cardMutations";
import {
  createFolder,
  deleteFolder,
  restoreFolder,
  updateFolder,
} from "@/lib/folderMutations";
import { shareQuery, writer } from "./appStore/ui";
import { bulkActionCopy } from "./bulkCardActions";
import { clipFolderName } from "./clipFolderName";
import { translationsAtom } from "./i18n";
import { folderQueries } from "./queries/folders";
import { fire } from "./scoped";
import { serverErrorMessage, translateErrorKey } from "./serverErrors";

/** Every folder, for a component's `reads`. */
export const Folders = shareQuery("Folders", folderQueries.list());

const Color = Schema.NullOr(Schema.Literals(FOLDER_COLORS));

const translations = Effect.map(
  AtomRegistry.AtomRegistry,
  (registry) => () => registry.get(translationsAtom)
);

// The answer still gets its notification when the phone's drawer closes and
// takes the component that sent the write with it.
const outlive = (effect: Effect.Effect<void>) =>
  Effect.asVoid(Effect.forkDetach(effect));

export class SetFolderColor extends Command.Service<SetFolderColor>()(
  "folders/SetColor",
  { args: { color: Color, folderId: Schema.String } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const i18n = yield* translations;
      const send = yield* writer(updateFolder);
      return ({
        color,
        folderId,
      }: {
        color: FolderColor | null;
        folderId: string;
      }) =>
        outlive(
          send({ body: { color }, params: { folderId } }).pipe(
            Effect.match({
              onFailure: (error) => {
                const { t } = i18n();
                toast.error(
                  serverErrorMessage(
                    t("errors"),
                    error,
                    t("sidebar.folders")("colorFailed")
                  )
                );
              },
              onSuccess: () => undefined,
            })
          )
        );
    })
  );
}

/** Deletes a folder, with Undo in the notification. */
export class DeleteFolder extends Command.Service<DeleteFolder>()(
  "folders/Delete",
  { args: { folderId: Schema.String, name: Schema.String } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const i18n = yield* translations;
      const send = yield* writer(deleteFolder);
      const sendRestore = yield* writer(restoreFolder);
      const failed =
        (key: "deleteFailed" | "restoreFailed") => (error: unknown) => {
          const { t } = i18n();
          toast.error(
            serverErrorMessage(t("errors"), error, t("sidebar.folders")(key))
          );
        };
      const restore = (folderId: string) =>
        sendRestore({ params: { folderId } }).pipe(
          Effect.match({
            onFailure: failed("restoreFailed"),
            onSuccess: () => undefined,
          })
        );
      return ({ folderId, name }) =>
        outlive(
          send({ params: { folderId } }).pipe(
            Effect.match({
              onFailure: failed("deleteFailed"),
              onSuccess: () => {
                const { t } = i18n();
                const tf = t("sidebar.folders");
                toast.success(tf("deleted", { name: clipFolderName(name) }), {
                  action: {
                    label: t("common")("undo"),
                    onClick: () => fire(restore(folderId)),
                  },
                  description: tf("deletedDescription"),
                  duration: UNDO_TOAST_DURATION_MS,
                  id: `folder-delete-${folderId}`,
                });
              },
            })
          )
        );
    })
  );
}

/** Adds the card dropped on a folder to it. */
export class DropCardInFolder extends Command.Service<DropCardInFolder>()(
  "folders/DropCard",
  {
    args: {
      cardId: Schema.String,
      folderId: Schema.String,
      name: Schema.String,
    },
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const i18n = yield* translations;
      const send = yield* writer(addCardsToFolder);
      return ({ cardId, folderId, name }) =>
        outlive(
          send({ body: { cardIds: [cardId] }, params: { folderId } }).pipe(
            Effect.match({
              onFailure: (error) => {
                const { t } = i18n();
                toast.error(
                  serverErrorMessage(
                    t("errors"),
                    error,
                    bulkActionCopy.failed(
                      "addToFolder",
                      t("lib.bulkCardActions")
                    )
                  )
                );
              },
              onSuccess: (result) => {
                const { t } = i18n();
                const copy = t("lib.bulkCardActions");
                if (result.folderLimitIds.length > 0) {
                  toast.error(
                    translateErrorKey(
                      t("errors"),
                      "folders.TOO_MANY_FOLDERS_ON_CARD"
                    )
                  );
                } else if (result.failedIds.length > 0) {
                  toast.error(bulkActionCopy.failed("addToFolder", copy));
                } else {
                  toast.success(
                    bulkActionCopy.done("addToFolder", 1, name, copy)
                  );
                }
              },
            })
          )
        );
    })
  );
}

/** Creates a folder; answers with it, or with why not. */
export class CreateFolder extends Command.Service<CreateFolder>()(
  "folders/Create",
  {
    args: { name: Schema.String },
    success: Schema.TaggedStruct("Answered", {
      error: Schema.NullOr(Schema.String),
      folder: Schema.NullOr(
        Schema.Struct({ id: Schema.String, name: Schema.String })
      ),
    }),
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const i18n = yield* translations;
      const send = yield* writer(createFolder);
      return ({ name }) =>
        send({ body: { name } }).pipe(
          Effect.match({
            onFailure: (error) => {
              const { t } = i18n();
              return {
                _tag: "Answered" as const,
                error: serverErrorMessage(
                  t("errors"),
                  error,
                  t("sidebar.newFolder")("createFailed")
                ),
                folder: null,
              };
            },
            onSuccess: ({ id, name: made }) => ({
              _tag: "Answered" as const,
              error: null,
              folder: { id, name: made },
            }),
          })
        );
    })
  );
}

export const folderCommands = Layer.mergeAll(
  SetFolderColor.layer,
  DeleteFolder.layer,
  DropCardInFolder.layer
);
