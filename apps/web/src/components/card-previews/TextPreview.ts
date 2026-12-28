import "./previews.css";
import { Effect, Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { toast } from "@/components/ui/toast";
import { currentTranslations, I18n } from "@/lib/i18n";
import { MarkdownEditor } from "../text-editor/MarkdownEditor";
import type { CardLinkOptions } from "../text-editor/types";

export const EditorCardLinks = Schema.declare(
  (value: unknown): value is CardLinkOptions =>
    typeof value === "object" && value !== null
);

export const textEvents = {
  ChangedContent: { value: Schema.String },
  OpenedCard: { id: Schema.String },
};
const Events = UiSchema.TaggedEnum(textEvents);
const Message = UiSchema.TaggedEnum({
  ...textEvents,
  HitLimit: {},
});

class SayTooLarge extends Command.Service<SayTooLarge>()(
  "cards/SayNoteTooLarge",
  {}
) {
  static readonly layer = this.toLayer(
    Effect.map(
      currentTranslations,
      (words) => () =>
        Effect.sync(() => {
          toast.error(words().t("textEditor.note")("tooLarge"));
        })
    )
  );
}

/** An open note, to read. Its to-dos can be ticked, unless it is `readOnly`. */
export const TextPreview = Html.component({
  name: "TextPreview",
  props: Schema.Struct({
    cardLinks: Schema.optional(EditorCardLinks),
    readOnly: Schema.Boolean,
    value: Schema.String,
  }),
  model: Schema.Null,
  message: Message,
  events: Events,
  reads: { i18n: I18n },
})
  .make({
    init: () => null,
    update: ($, event) =>
      event._tag === "HitLimit" ? $.run(SayTooLarge.make()) : $.emit(event),
    view: (h) => {
      const { cardLinks, readOnly, value } = h.props;
      const { t } = h.reads.i18n;
      return h.div.class("text-preview").children(
        MarkdownEditor(h, {
          key: "editor",
          onEmit: {
            Changed: ({ markdown }) =>
              Message.ChangedContent({ value: markdown }),
            LimitExceeded: () => Message.HitLimit(),
            OpenCard: ({ cardId }) => Message.OpenedCard({ id: cardId }),
            PasteFiles: () => undefined,
            Save: () => undefined,
          },
          props: {
            ariaLabel: t("textEditor.note")("contentLabel"),
            autoFocus: false,
            blurOnEscape: false,
            cardLinks,
            className: "text-preview-editor",
            disabled: true,
            placeholder: "",
            takesFiles: false,
            takesSave: false,
            ticks: !readOnly,
            value,
            variant: "modal",
          },
        })
      );
    },
  })
  .pipe(Component.provide(SayTooLarge.layer));
