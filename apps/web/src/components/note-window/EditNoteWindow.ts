import "./noteWindow.css";
import { Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import {
  CardPanel,
  panelEvents,
  panelProps,
} from "@/components/card-modal/CardPanel";
import { saveStateLabel } from "@/components/card-modal/cardModalText";
import { highlightLayer } from "@/components/card-previews/highlightCommands";
import {
  EditorCardLinks,
  textEvents,
} from "@/components/card-previews/TextPreview";
import { MarkdownEditor } from "@/components/text-editor/MarkdownEditor";
import { I18n } from "@/lib/i18n";
import { ShowError } from "@/lib/toastCommand";
import { noteWindow } from "./noteWindow";

// Only a link has a picture to replace.
const { ClickedReplaceImage, ...ofNotes } = panelEvents;
const events = { ...ofNotes, ...textEvents, DoneEditing: {} };
const Events = UiSchema.TaggedEnum(events);
const Message = UiSchema.TaggedEnum({
  ...events,
  ClickedReplaceImage,
  HitLimit: {},
});

/** The window a saved note is edited in, over its card. */
export const EditNoteWindow = Html.component({
  name: "EditNoteWindow",
  props: Schema.Struct({
    cardLinks: Schema.optional(EditorCardLinks),
    /** The note with any edits not saved yet. */
    content: Schema.String,
    open: Schema.Boolean,
    panel: Schema.Struct(panelProps),
    saveStatus: Schema.NullOr(Schema.Literals(["error", "saved", "saving"])),
  }),
  model: Schema.Null,
  message: Message,
  events: Events,
  reads: { i18n: I18n },
})
  .make({
    init: () => null,
    update: ($, event) => {
      switch (event._tag) {
        case "HitLimit":
          return $.run(
            ShowError.make({
              message: $.reads.i18n.t("textEditor")("note.tooLarge"),
            })
          );
        case "ClickedReplaceImage":
          return $.model;
        default:
          return $.emit(event);
      }
    },
    view: (h) => {
      const { cardLinks, content, open, panel, saveStatus } = h.props;
      const { i18n } = h.reads;
      return noteWindow(h, {
        actions: h.p
          .attr("role", "status")
          .class(
            "note-window-status",
            saveStatus === "error" ? "danger" : "muted"
          )
          .children(
            saveStatus
              ? saveStateLabel(
                  saveStatus,
                  i18n.t("cardModal"),
                  i18n.t("common")
                )
              : ""
          ),
        canFinish: true,
        details: h.aside
          .attr("aria-label", i18n.t("cardModal.header")("detailsLabel"))
          .class("note-window-details")
          .children(
            CardPanel(h, {
              key: "panel",
              onEmit: (event) => event,
              props: panel,
            })
          ),
        editor: MarkdownEditor(h, {
          key: "editor",
          onEmit: {
            Changed: ({ markdown }) =>
              Message.ChangedContent({ value: markdown }),
            LimitExceeded: () => Message.HitLimit(),
            OpenCard: ({ cardId }) => Message.OpenedCard({ id: cardId }),
            PasteFiles: () => undefined,
            Save: () => Message.DoneEditing(),
          },
          props: {
            ariaLabel: i18n.t("textEditor")("note.contentLabel"),
            autoFocus: true,
            blurOnEscape: false,
            cardLinks,
            className: "note-window-editor",
            disabled: false,
            placeholder: i18n.t("textEditor")("note.placeholder"),
            takesFiles: false,
            takesSave: true,
            value: content,
            variant: "document",
          },
        }),
        finishLabel: i18n.t("common")("done"),
        i18n,
        onClose: () => Message.DoneEditing(),
        onFinish: Message.DoneEditing(),
        open,
        title: i18n.t("cardModal.header")("editTooltip"),
      });
    },
  })
  .pipe(Component.provide(highlightLayer), Component.provide(ShowError.layer));
