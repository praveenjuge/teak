import "./tags.css";
import type { TeakTranslator } from "@teak/shared/i18n";
import { Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { Plus, Sparkles, X } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import { cardTagCommands } from "@/lib/cardTagCommands";
import {
  addTypedTag,
  afterSentTags,
  noTagEdits,
  removeTag,
  sameTags,
  TagEdits,
  TaggedCard,
} from "@/lib/cardTagEdits";
import { I18n, type Translations } from "@/lib/i18n";
import { translateServerMessage } from "@/lib/serverErrors";
import { fieldClass, tagDialog, tagInputClass } from "./tagDialog";

const TAG_CHIP_CLASS = "tag-chip";

const Message = UiSchema.TaggedEnum({
  Added: {},
  ChangedCard: {},
  ChangedTags: {},
  ClickedClose: {},
  ClickedRemove: { ai: Schema.Boolean, tag: Schema.String },
  SentTags: { saved: Schema.Boolean, tags: Schema.Array(Schema.String) },
  Typed: { value: Schema.String },
});
const Close = Schema.TaggedStruct("Close", {});
const Props = Schema.Struct({
  /**
   * Null while the card is unknown: nothing is written then, since a whole
   * new tag list would replace the tags it has.
   */
  card: Schema.NullOr(TaggedCard),
  open: Schema.Boolean,
});
type H = Html.H<typeof Message.Type>;
type T = TeakTranslator<"modals.tagManagement">;

function chips(h: H, tags: readonly string[], t: T, ai: boolean) {
  if (!tags.length) {
    return;
  }
  const buttons = tags.map((name) =>
    h.div
      .key(name)
      .class("tag-chip-pair")
      .children(
        h.span.class(TAG_CHIP_CLASS).children(ai && Icon(h, Sparkles), name),
        h.button
          .attrs({
            type: "button",
            "aria-label": t(ai ? "removeTeakTag" : "removeUserTag", {
              tag: name,
            }),
            "data-slot": "button",
          })
          .class(
            buttonVariants({ size: "sm", variant: "outline" }),
            "tag-chip-remove"
          )
          .on("click", Message.ClickedRemove({ ai, tag: name }))
          .children(Icon(h, X))
      )
  );
  return h.div
    .key(ai ? "teak" : "user")
    .children(
      h.h3
        .class("tag-dialog-section")
        .children(t(ai ? "teakTags" : "yourTags")),
      h.div.class("tag-dialog-chips").children(buttons)
    );
}
function tagField(
  h: H,
  { input, error }: typeof TagEdits.Type,
  i18n: Translations
) {
  const t = i18n.t("modals.tagManagement");
  const hasTag = Boolean(input.trim());
  return h.div.children(
    h.label
      .attr("for", "new-tag")
      .class("tag-field-label")
      .children(t("addLabel")),
    h.div.class("tag-field").children(
      h.input
        .attrs({
          id: "new-tag",
          "data-slot": "input",
          autofocus: "",
          maxlength: "100",
          placeholder: t("placeholder"),
        })
        .class(fieldClass, tagInputClass, "fill")
        .value(input)
        .on("input", ({ value }) => Message.Typed({ value }))
        .on(
          "keydown",
          ({ key, composing }: Html.KeyPayload) =>
            !composing && key === "Enter" && hasTag
              ? Message.Added()
              : undefined,
          { preventDefault: true }
        ),
      h.button
        .attrs({
          type: "button",
          "aria-label": t("addTag"),
          "data-slot": "button",
        })
        .class(buttonVariants({ size: "icon" }))
        .disabled(!hasTag)
        .on("click", Message.Added())
        .children(Icon(h, Plus))
    ),
    error &&
      h.p
        .attr("role", "alert")
        .class("tag-field-error")
        .children(translateServerMessage(i18n.t("errors"), error))
  );
}

/** Adds and removes one card's tags. */
export const CardTags = Html.component({
  name: "TagManagement",
  model: TagEdits,
  props: Props,
  message: Message,
  events: Close,
  reads: { i18n: I18n },
})
  .make({
    init: () => noTagEdits,
    onPropsChange: ({ card }, { card: before }) => {
      if (card?.id !== before?.id) {
        return Message.ChangedCard();
      }
      return card && before && !sameTags(card.tags, before.tags)
        ? Message.ChangedTags()
        : undefined;
    },
    update: {
      Added: ($) => {
        const { card } = $.props;
        if (!card) {
          return $.model;
        }
        const { command, edits } = addTypedTag(card, $.model);
        const next = $.set(edits);
        return command ? next.run(command) : next;
      },
      ChangedCard: ($) => $.set(noTagEdits),
      ChangedTags: ($) => $.evolve({ pending: null }),
      ClickedClose: ($) => $.emit(Close.make({})),
      ClickedRemove: ($, clicked) => {
        const { card } = $.props;
        if (!card) {
          return $.model;
        }
        const { command, edits } = removeTag(card, $.model, clicked);
        return $.set(edits).run(command);
      },
      SentTags: ($, sent) => afterSentTags($.model, sent),
      Typed: ($, { value }) => $.evolve({ error: null, input: value }),
    },
    view: (h, model) => {
      const { card, open } = h.props;
      const { i18n } = h.reads;
      const t = i18n.t("modals.tagManagement");
      const tags = card?.tags ?? [];
      const aiTags = card?.aiTags ?? [];
      return tagDialog(
        h,
        { close: i18n.t("ui")("close"), open, title: t("title") },
        Message.ClickedClose(),
        () =>
          h.div
            .class("stack-lg")
            .children(
              tagField(h, model, i18n),
              chips(h, tags, t, false),
              chips(h, aiTags, t, true),
              !(tags.length || aiTags.length) &&
                h.div
                  .class("tag-dialog-empty")
                  .children(h.p.children(t("empty")))
            )
      );
    },
  })
  .pipe(Component.provide(cardTagCommands));
