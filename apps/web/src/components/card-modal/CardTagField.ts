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

const chipRemoveClass =
  "flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-foreground/10 hover:text-foreground pointer-fine:absolute pointer-fine:-top-1.5 pointer-fine:-right-1.5 pointer-fine:rounded-full pointer-fine:bg-foreground pointer-fine:text-background pointer-fine:opacity-0 pointer-fine:shadow-sm pointer-fine:transition-opacity pointer-fine:hover:bg-foreground pointer-fine:hover:text-background pointer-fine:focus-visible:opacity-100 pointer-fine:group-hover/tag:opacity-100 [&_svg]:size-3 pointer-fine:[&_svg]:size-2.5";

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
    .class(
      "group/tag bg-secondary text-secondary-foreground relative inline-flex h-6 max-w-full items-center gap-0.5 rounded-md pr-1 pl-2 text-sm pointer-fine:pr-2"
    )
    .children(
      h.button
        .attrs({ dir: "auto", title: t("showTagged", { tag }), type: "button" })
        .class("truncate hover:underline hover:underline-offset-2")
        .on("click", Message.ClickedTag({ tag }))
        .children(tag),
      !readOnly && removeButton(h, t("removeTag", { tag }), tag, false)
    );
}

function suggestedTag(h: H, t: T, tag: string, readOnly: boolean) {
  return h.span
    .key(tag)
    .class(
      "group/tag text-muted-foreground outline-border relative inline-flex h-6 max-w-full items-center gap-1 rounded-md pr-1 pl-1.5 text-sm outline-1 -outline-offset-1 outline-dashed pointer-fine:pr-2"
    )
    .children(
      readOnly
        ? h.button
            .attrs({
              dir: "auto",
              title: t("teakTagHint", { tag }),
              type: "button",
            })
            .class(
              "truncate hover:underline hover:underline-offset-2 hover:text-foreground"
            )
            .on("click", Message.ClickedTag({ tag }))
            .children(tag)
        : h.button
            .attrs({
              "aria-label": t("keepTag", { tag }),
              title: t("keepTagHint", { tag }),
              type: "button",
            })
            .class(
              "hover:text-foreground inline-flex min-w-0 items-center gap-1"
            )
            .on("click", Message.ClickedKeep({ tag }))
            .children(
              Icon(h, Plus, { class: "size-3 shrink-0" }),
              h.span.attr("dir", "auto").class("truncate").children(tag)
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
  return h.span.class("flex min-w-24 flex-1 items-center gap-1").children(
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
      .class(
        "peer placeholder:text-muted-foreground/60 focus-visible:bg-background focus-visible:ring-ring/40 aria-invalid:ring-destructive/60 h-6 min-w-0 flex-1 rounded-md bg-transparent px-1.5 text-sm outline-none focus-visible:ring-1 aria-invalid:ring-1"
      )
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
        class: "pointer-events-none peer-focus:hidden max-sm:hidden",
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
      return h.div.class("contents").children(
        h.div
          .class("flex flex-wrap items-center gap-1")
          .children(
            h.div
              .class("contents")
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
            .class("text-destructive mt-1.5 text-xs")
            .children(translateServerMessage(i18n.t("errors"), model.error))
      );
    },
  })
  .pipe(Component.provide(cardTagCommands));
