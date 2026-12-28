import { LINK_PASTE_LIMIT } from "@teak/shared/constants";
import { Effect, Layer, Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiAtom from "effect/ui/UiAtom";
import * as UiSchema from "effect/ui/UiSchema";
import { DraftLinks } from "@/components/forms/composerCardLinks";
import {
  closeNewNote,
  composerAtom,
  discardDraft,
  draftAtom,
} from "@/components/forms/composerState";
import { submitDraft } from "@/components/forms/saveNote";
import { MarkdownEditor } from "@/components/text-editor/MarkdownEditor";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { detached, withApp } from "@/lib/appStore/ui";
import { I18n } from "@/lib/i18n";
import { loadedMarkdownTools } from "@/lib/markdownLater";
import { runAppCommand } from "@/lib/runAppCommand";
import { ShowError } from "@/lib/toastCommand";
import { enqueueFiles } from "@/lib/upload/uploads";
import { noteWindow } from "./noteWindow";

export const Draft = UiAtom.share(draftAtom, { name: "Draft" });
export const State = UiAtom.share(composerAtom, { name: "Composer" });

const FilesSchema = Schema.declare((value: unknown): value is File[] =>
  Array.isArray(value)
);

const Message = UiSchema.TaggedEnum({
  Discarded: {},
  Edited: { markdown: Schema.String },
  /** Closing saves too, so nothing written is ever lost. */
  Finished: {},
  HitLimit: {},
  OpenedCard: { cardId: Schema.String },
  PastedFiles: { files: FilesSchema },
  Toggled: { open: Schema.Boolean },
});

/** Closes the window and saves what is in it, if anything is. */
export class FinishNote extends Command.Service<FinishNote>()(
  "note/FinishNote",
  { args: {} }
) {
  // Saving carries on when the window goes, as on leaving the page.
  static readonly layer = this.toLayer(
    withApp(() => detached(Effect.andThen(closeNewNote, submitDraft)))
  );
}

export class DiscardNote extends Command.Service<DiscardNote>()(
  "note/DiscardNote",
  { args: {} }
) {
  static readonly layer = this.toLayer(withApp(() => discardDraft));
}

class UploadPasted extends Command.Service<UploadPasted>()(
  "note/UploadPasted",
  { args: { files: FilesSchema } }
) {
  static readonly layer = this.toLayer(
    withApp(({ files }: { files: File[] }) => enqueueFiles(files))
  );
}

/** Saves the note, then goes to a card it links to. */
export class OpenLinkedCard extends Command.Service<OpenLinkedCard>()(
  "note/OpenLinkedCard",
  { args: { cardId: Schema.String } }
) {
  static readonly layer = this.toLayer(
    withApp(({ cardId }: { cardId: string }) =>
      detached(
        Effect.andThen(
          Effect.andThen(closeNewNote, runAppCommand({ cardId, kind: "card" })),
          submitDraft
        )
      )
    )
  );
}

/** The window a new note is written in, over any page. */
export const NewNoteWindow = Html.component({
  name: "NewNoteWindow",
  model: Schema.Struct({
    /** What the window shows while it closes, when the draft has gone. */
    leaving: Schema.NullOr(Schema.String),
  }),
  message: Message,
  reads: {
    draft: Draft,
    i18n: I18n,
    links: DraftLinks,
    state: {
      onChange: ({ open }) => Message.Toggled({ open }),
      provider: State,
    },
  },
})
  .make({
    init: () => ({ leaving: null }),
    update: {
      Discarded: ($) =>
        $.evolve({ leaving: $.reads.draft }).run(DiscardNote.make()),
      Edited: ($, { markdown }) => $.run(Draft.set(markdown)),
      Finished: ($) =>
        $.evolve({ leaving: $.reads.draft }).run(FinishNote.make()),
      HitLimit: ($) =>
        $.run(
          ShowError.make({
            message: $.reads.i18n.t("textEditor")("note.tooLarge"),
          })
        ),
      OpenedCard: ($, { cardId }) =>
        $.evolve({ leaving: $.reads.draft }).run(
          OpenLinkedCard.make({ cardId })
        ),
      PastedFiles: ($, { files }) => $.run(UploadPasted.make({ files })),
      Toggled: ($, { open }) => (open ? $.evolve({ leaving: null }) : $.model),
    },
    view: (h, { leaving }) => {
      const { draft, i18n, links, state } = h.reads;
      const t = i18n.t("forms.addCard");
      const value = state.open ? draft : (leaving ?? draft);
      const hasContent = value.trim() !== "";
      // Read, not followed: the tools' arrival changes nothing until the
      // next keystroke, which picks them up.
      const pasted = loadedMarkdownTools()?.extractLinkList(value)?.length ?? 0;
      let finishLabel = i18n.t("common")("save");
      if (pasted > LINK_PASTE_LIMIT) {
        finishLabel = t("saveFirstLinks", { count: LINK_PASTE_LIMIT });
      } else if (pasted > 0) {
        finishLabel = t("saveLinks", { count: pasted });
      }
      return noteWindow(h, {
        actions:
          hasContent &&
          h.button
            .attrs({ "data-slot": "button", type: "button" })
            .class(buttonVariants({ size: "sm", variant: "ghost" }))
            .on("click", Message.Discarded())
            .children(t("discard")),
        canFinish: hasContent,
        editor: MarkdownEditor(h, {
          key: "editor",
          onEmit: {
            Changed: ({ markdown }) => Message.Edited({ markdown }),
            LimitExceeded: () => Message.HitLimit(),
            OpenCard: ({ cardId }) => Message.OpenedCard({ cardId }),
            PasteFiles: ({ files }) => Message.PastedFiles({ files }),
            Save: () => Message.Finished(),
          },
          props: {
            ariaLabel: i18n.t("textEditor")("note.contentLabel"),
            autoFocus: true,
            blurOnEscape: false,
            cardLinks: links,
            className: "note-window-editor",
            disabled: false,
            placeholder: t("placeholder"),
            takesFiles: true,
            takesSave: true,
            value,
            variant: "document",
          },
        }),
        finishLabel,
        i18n,
        onClose: () => Message.Finished(),
        onFinish: Message.Finished(),
        open: state.open,
        title: t("newNote"),
      });
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        DiscardNote.layer,
        FinishNote.layer,
        OpenLinkedCard.layer,
        ShowError.layer,
        UploadPasted.layer
      )
    )
  );
