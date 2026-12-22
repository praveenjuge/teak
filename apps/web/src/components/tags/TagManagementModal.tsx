import type { TeakTranslator } from "@teak/i18n";
import { Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { Plus, Sparkles, X } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { EffectView } from "@/components/ui/EffectView";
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
import type { ClientCard } from "@/lib/cardTypes";
import { I18n, type Translations } from "@/lib/i18n";
import { translateServerMessage } from "@/lib/serverErrors";
import { fieldClass, tagDialog, tagInputClass } from "./tagDialog";

const TAG_CHIP_CLASS =
  "inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-l-full border border-r-0 bg-background px-3 font-medium text-sm has-[>svg]:px-2.5 dark:border-input dark:bg-input/30 [&_svg]:size-4 [&_svg]:shrink-0";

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
      .class("inline-flex")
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
            "rounded-l-none"
          )
          .on("click", Message.ClickedRemove({ ai, tag: name }))
          .children(Icon(h, X))
      )
  );
  return h.div
    .key(ai ? "teak" : "user")
    .children(
      h.h3
        .class("text-sm leading-none font-medium")
        .children(t(ai ? "teakTags" : "yourTags")),
      h.div.class("mt-2 flex flex-wrap gap-2").children(buttons)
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
      .class("text-sm/none font-medium flex items-center gap-2 select-none")
      .children(t("addLabel")),
    h.div.class("mt-2 flex gap-2").children(
      h.input
        .attrs({
          id: "new-tag",
          "data-slot": "input",
          autofocus: "",
          maxlength: "100",
          placeholder: t("placeholder"),
        })
        .class(fieldClass, tagInputClass, "flex-1")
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
        .class("text-destructive mt-2 text-sm")
        .children(translateServerMessage(i18n.t("errors"), error))
  );
}

/** Adds and removes one card's tags. */
const CardTags = Html.component({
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
            .class("space-y-4")
            .children(
              tagField(h, model, i18n),
              chips(h, tags, t, false),
              chips(h, aiTags, t, true),
              !(tags.length || aiTags.length) &&
                h.div
                  .class("text-muted-foreground py-4 text-center")
                  .children(h.p.children(t("empty")))
            )
      );
    },
  })
  .pipe(Component.provide(cardTagCommands));

export function TagManagementModal({
  card,
  onOpenChange,
  open,
}: {
  card: Pick<ClientCard, "aiTags" | "id" | "isHidden" | "tags"> | null;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  return (
    <EffectView
      component={CardTags}
      onEmit={() => onOpenChange(false)}
      props={{
        card: card && {
          aiTags: card.aiTags ?? [],
          id: card.id,
          isHidden: Boolean(card.isHidden),
          tags: card.tags ?? [],
        },
        open,
      }}
    />
  );
}
