import "./open-card.css";
import type { TeakTranslator } from "@teak/shared/i18n";
import { Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { Plus, X } from "vadivam";
import { Icon } from "@/components/ui/Icon";
import { kbdGroup } from "@/components/ui/parts";
import { cardTagCommands } from "@/lib/cardTagCommands";
import {
  addTypedTag,
  afterSentTags,
  keepAiTag,
  noTagEdits,
  removeTag,
  sameTags,
  TagEdits,
  TaggedCard,
} from "@/lib/cardTagEdits";
import { I18n } from "@/lib/i18n";
import { translateServerMessage } from "@/lib/serverErrors";
import { panelFieldAttribute } from "./cardModalKeys";

const chipRemoveClass = "card-tag-remove";

const Message = UiSchema.TaggedEnum({
  Added: {},
  ChangedCard: {},
  ChangedTags: {},
  ClickedKeep: { tag: Schema.String },
  ClickedRemove: { ai: Schema.Boolean, tag: Schema.String },
  ClickedTag: { tag: Schema.String },
  SentTags: { saved: Schema.Boolean, tags: Schema.Array(Schema.String) },
  Typed: { value: Schema.String },
});
const PickedTag = Schema.TaggedStruct("PickedTag", { tag: Schema.String });
type H = Html.H<typeof Message.Type>;
type T = TeakTranslator<"cardModal.panel">;

/** The tags Teak suggests that the card doesn't have as its own. */
export const suggestedTags = (card: {
  aiTags: readonly string[];
  tags: readonly string[];
}) => card.aiTags.filter((tag) => !card.tags.includes(tag));

function ownTag(h: H, t: T, tag: string, readOnly: boolean) {
  return h.span
    .key(tag)
    .class("card-tag")
    .children(
      h.button
        .attrs({ dir: "auto", title: t("showTagged", { tag }), type: "button" })
        .class("card-tag-name")
        .on("click", Message.ClickedTag({ tag }))
        .children(tag),
      !readOnly && removeButton(h, t("removeTag", { tag }), tag, false)
    );
}

function suggestedTag(h: H, t: T, tag: string, readOnly: boolean) {
  return h.span
    .key(tag)
    .class("card-tag-suggested")
    .children(
      readOnly
        ? h.button
            .attrs({
              dir: "auto",
              title: t("teakTagHint", { tag }),
              type: "button",
            })
            .class("card-tag-suggested-name")
            .on("click", Message.ClickedTag({ tag }))
            .children(tag)
        : h.button
            .attrs({
              "aria-label": t("keepTag", { tag }),
              title: t("keepTagHint", { tag }),
              type: "button",
            })
            .class("card-tag-suggested-add")
            .on("click", Message.ClickedKeep({ tag }))
            .children(
              Icon(h, Plus, { class: "icon-xs no-shrink" }),
              h.span.attr("dir", "auto").class("one-line").children(tag)
            ),
      !readOnly && removeButton(h, t("removeTeakTag", { tag }), tag, true)
    );
}

const removeButton = (h: H, label: string, tag: string, ai: boolean) =>
  h.button
    .attrs({ "aria-label": label, type: "button" })
    .class(chipRemoveClass)
    .on("click", Message.ClickedRemove({ ai, tag }))
    .children(Icon(h, X));

function field(
  h: H,
  t: T,
  { error, input }: typeof TagEdits.Type,
  lastTag: string | undefined
) {
  return h.label.class("card-tag-field").children(
    h.input
      .attrs({
        ...panelFieldAttribute("tags"),
        "aria-describedby": error ? h.id("error") : undefined,
        "aria-invalid": error ? "true" : undefined,
        "aria-keyshortcuts": "T",
        "aria-label": t("addTagLabel"),
        enterkeyhint: "done",
        maxlength: "100",
        placeholder: t("addTagPlaceholder"),
      })
      .class("card-tag-input")
      .value(input)
      .on("input", ({ value }) => Message.Typed({ value }))
      .on(
        "keydown",
        ({ composing, key }: Html.KeyPayload) => {
          if (composing) {
            return;
          }
          if ((key === "Enter" || key === ",") && input.trim()) {
            return Message.Added();
          }
          return key === "Backspace" && !input && lastTag !== undefined
            ? Message.ClickedRemove({ ai: false, tag: lastTag })
            : undefined;
        },
        { preventDefault: true }
      ),
    !input &&
      kbdGroup(h, ["T"], {
        class: "card-field-key",
      })
  );
}

/** A card's tags, Teak's suggestions after its own, and a field to add one. */
export const CardTagField = Html.component({
  name: "CardTagField",
  model: TagEdits,
  props: Schema.Struct({ card: TaggedCard, readOnly: Schema.Boolean }),
  message: Message,
  events: PickedTag,
  reads: { i18n: I18n },
})
  .make({
    init: () => noTagEdits,
    onPropsChange: ({ card }, { card: before }) => {
      if (card.id !== before.id) {
        return Message.ChangedCard();
      }
      return sameTags(card.tags, before.tags)
        ? undefined
        : Message.ChangedTags();
    },
    update: {
      Added: ($) => {
        const { command, edits } = addTypedTag($.props.card, $.model);
        const next = $.set(edits);
        return command ? next.run(command) : next;
      },
      ChangedCard: ($) => $.set(noTagEdits),
      ChangedTags: ($) => $.evolve({ pending: null }),
      ClickedKeep: ($, { tag }) => {
        const { command, edits } = keepAiTag($.props.card, $.model, tag);
        const next = $.set(edits);
        return command ? next.run(command) : next;
      },
      ClickedRemove: ($, clicked) => {
        const { command, edits } = removeTag($.props.card, $.model, clicked);
        return $.set(edits).run(command);
      },
      ClickedTag: ($, { tag }) => $.emit(PickedTag.make({ tag })),
      SentTags: ($, sent) => afterSentTags($.model, sent),
      Typed: ($, { value }) => $.evolve({ error: null, input: value }),
    },
    view: (h, model) => {
      const { card, readOnly } = h.props;
      const { i18n } = h.reads;
      const t = i18n.t("cardModal.panel");
      return h.div.class("no-box").children(
        h.div
          .class("card-tags")
          .children(
            h.div
              .class("no-box")
              .children(
                ...card.tags.map((tag) => ownTag(h, t, tag, readOnly)),
                ...suggestedTags(card).map((tag) =>
                  suggestedTag(h, t, tag, readOnly)
                )
              ),
            !readOnly && field(h, t, model, card.tags.at(-1))
          ),
        !readOnly &&
          model.error &&
          h.p
            .attrs({ id: h.id("error"), role: "alert" })
            .class("card-tags-error")
            .children(translateServerMessage(i18n.t("errors"), model.error))
      );
    },
  })
  .pipe(Component.provide(cardTagCommands));
