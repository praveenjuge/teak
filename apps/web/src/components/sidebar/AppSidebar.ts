import { Effect, Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiAtom from "effect/ui/UiAtom";
import * as UiSchema from "effect/ui/UiSchema";
import { addCardActions, addStateAtom } from "@/components/forms/addCard";
import { dataOf } from "@/lib/appStore/store";
import { withApp } from "@/lib/appStore/ui";
import { Folders } from "@/lib/folderCommands";
import type { FolderSummary } from "@/lib/folders";
import { onlineRetry } from "@/lib/onlineRetry";
import { sidebarRequests } from "./SidebarNav";
import { SidebarPanel } from "./SidebarPanel";

const FolderDialog = Component.lazy("FolderDialog", () =>
  Effect.runPromise(
    Effect.tryPromise(() => import("../folders/FolderDialog")).pipe(
      Effect.retry(onlineRetry),
      Effect.map((module) => module.FolderDialog)
    )
  )
);

const AddState = UiAtom.share(addStateAtom, { name: "AddState" });

const NewKind = sidebarRequests.PickedNew.value;

/** What New makes: a note, an upload or a recording. */
class AddCard extends Command.Service<AddCard>()("sidebar/AddCard", {
  args: { value: NewKind },
}) {
  static readonly layer = this.toLayer(
    withApp(
      ({ value }: { value: typeof NewKind.Type }) => addCardActions[value]
    )
  );
}

const EditedFolder = Schema.declare(
  (value: unknown): value is FolderSummary =>
    typeof value === "object" && value !== null && "kind" in value
);

const Message = UiSchema.TaggedEnum({
  ClosedDialog: {},
  ...sidebarRequests,
  SavedFolder: {},
});

/** The sidebar, with the dialog that makes and edits its folders. */
export const AppSidebar = Html.component({
  name: "AppSidebar",
  model: Schema.Struct({
    /** What the dialog shows, which stays while it closes. */
    dialog: Schema.NullOr(
      Schema.Struct({
        focusQuery: Schema.Boolean,
        folder: Schema.NullOr(EditedFolder),
      })
    ),
    open: Schema.Boolean,
  }),
  message: Message,
  reads: { add: AddState, folders: Folders },
})
  .make({
    init: () => ({ dialog: null, open: false }),
    update: {
      ClosedDialog: ($) => $.evolve({ open: false }),
      PickedNew: ($, { value }) => $.run(AddCard.make({ value })),
      RequestedDialog: ($, { focusQuery, id }) => {
        const folder =
          dataOf($.reads.folders)?.find((item) => item.id === id) ?? null;
        return folder || id === null
          ? $.set({ dialog: { focusQuery, folder }, open: true })
          : $.model;
      },
      SavedFolder: ($) => $.model,
    },
    view: (h, { dialog, open }) =>
      h.div.class("contents").children(
        SidebarPanel(h, {
          key: "panel",
          onEmit: {
            PickedNew: ({ value }) => Message.PickedNew({ value }),
            RequestedDialog: ({ focusQuery, id }) =>
              Message.RequestedDialog({ focusQuery, id }),
          },
          props: { add: { ...h.reads.add, newNote: true } },
        }),
        dialog &&
          FolderDialog(h, {
            key: "folder",
            onEmit: {
              Close: () => Message.ClosedDialog(),
              Saved: () => Message.SavedFolder(),
            },
            props: { ...dialog, open, query: null, queryNote: null },
          })
      ),
  })
  .pipe(Component.provide(AddCard.layer));
