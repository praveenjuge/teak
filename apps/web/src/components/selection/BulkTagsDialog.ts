import { MAX_BULK_TAGS, MAX_TAG_NAME_LENGTH } from "@teak/shared/cards/tags";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import {
  fieldClass,
  tagDialog,
  tagInputClass,
} from "@/components/tags/tagDialog";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { explainInvalidTagEdit, parseTagList } from "@/lib/cardTags";
import { I18n, type Translations } from "@/lib/i18n";

const Props = Schema.Struct({
  /** How many cards are picked. */
  count: Schema.Number,
  mode: Schema.Literals(["add", "remove"]),
  open: Schema.Boolean,
  /** Tags the picked cards have, to remove with a click. */
  suggestions: Schema.Array(Schema.String),
});
const Model = Schema.Struct({
  input: Schema.String,
  picked: Schema.Array(Schema.String),
});
const Action = UiSchema.TaggedEnum({
  Close: {},
  Save: { tags: Schema.Array(Schema.String) },
});
const Message = UiSchema.TaggedEnum({
  Close: {},
  Typed: { value: Schema.String },
  Toggle: { tag: Schema.String },
  Submit: {},
  Reset: {},
});
// One is on the page at a time.
const INPUT_ID = "bulk-tags";
type H = Html.H<typeof Message.Type>;
type Data = typeof Props.Type;
type State = typeof Model.Type;

/** What the dialog says. */
function wording({ count, mode }: Data, { t: words }: Translations) {
  const t = words("selection.tagsDialog");
  const adds = mode === "add";
  return {
    title: t(adds ? "addTitle" : "removeTitle", { count }),
    description: t(adds ? "addDescription" : "removeDescription"),
    label: t("label"),
    cancel: words("common")("cancel"),
    close: words("ui")("close"),
    placeholder: t(adds ? "addPlaceholder" : "removePlaceholder"),
    submit: t(adds ? "addSubmit" : "removeSubmit"),
    tooLong: t("tagTooLong", { max: MAX_TAG_NAME_LENGTH }),
    tooMany: t("tooManyTags", { max: MAX_BULK_TAGS }),
  };
}

function edit(p: Data, { input, picked }: State) {
  // Removing names tags as cards have them, so a typed `#old` stays `#old`.
  const existing =
    p.mode === "remove"
      ? [
          ...picked,
          ...input
            .split(",")
            .map((tag) => tag.trim())
            .filter(Boolean),
        ]
      : picked;
  const tags = parseTagList([...picked, input].join(","), existing);
  const invalid = explainInvalidTagEdit(tags, p.mode);
  const problem = invalid?.kind ?? null;
  return { tags, problem, canSubmit: tags.length > 0 && !problem };
}
function choices(h: H, p: Data, picked: readonly string[]) {
  if (p.mode === "add" || !p.suggestions.length) {
    return;
  }
  return h.div.class("flex max-h-40 flex-wrap gap-2 overflow-y-auto").children(
    p.suggestions.map((tag) => {
      const selected = picked.includes(tag);
      return h.button
        .key(tag)
        .attrs({
          "aria-pressed": selected ? "true" : "false",
          "data-slot": "button",
          type: "button",
          title: tag,
        })
        .class(
          buttonVariants({
            variant: selected ? "default" : "outline",
            size: "sm",
          }),
          "max-w-full justify-start"
        )
        .on("click", Message.Toggle({ tag }))
        .children(h.span.class("truncate").children(tag));
    })
  );
}
function form(h: H, p: Data, state: State, words: ReturnType<typeof wording>) {
  const { problem, canSubmit } = edit(p, state);
  const field = h.div.class("space-y-2").children(
    h.label.attr("for", INPUT_ID).class("sr-only").children(words.label),
    h.input
      .attrs({
        id: INPUT_ID,
        autofocus: "",
        placeholder: words.placeholder,
        "data-slot": "input",
      })
      .class(fieldClass, tagInputClass)
      .value(state.input)
      .on("input", ({ value }) => Message.Typed({ value })),
    problem &&
      h.p
        .attr("role", "alert")
        .class("text-destructive text-sm")
        .children(words[problem])
  );
  const footer = h.div
    .attr("data-slot", "dialog-footer")
    .class("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end")
    .children(
      h.button
        .attrs({ type: "button", "data-slot": "button" })
        .class(buttonVariants({ variant: "outline" }))
        .on("click", Message.Close())
        .children(words.cancel),
      h.button
        .attrs({ type: "submit", "data-slot": "button" })
        .class(buttonVariants())
        .disabled(!canSubmit)
        .children(words.submit)
    );
  return h.form
    .class("space-y-4")
    .on("submit", Message.Submit(), { preventDefault: true })
    .children(choices(h, p, state.picked), field, footer);
}
const empty = () => ({ input: "", picked: [] });
/** Adds tags to the picked cards, or takes some off them. */
export const BulkTagsDialog = Html.component({
  name: "BulkTags",
  props: Props,
  model: Model,
  message: Message,
  events: Action,
  reads: { i18n: I18n },
}).make({
  init: empty,
  onPropsChange: (next, prev) =>
    next.open && (!prev.open || prev.mode !== next.mode)
      ? Message.Reset()
      : undefined,
  update: {
    Reset: empty,
    Typed: ($, { value }) => $.evolve({ input: value }),
    Toggle: ($, { tag }) => {
      const { picked } = $.model;
      return $.evolve({
        picked: picked.includes(tag)
          ? picked.filter((item) => item !== tag)
          : [...picked, tag],
      });
    },
    Close: ($) => $.emit(Action.Close()),
    Submit: ($) => {
      const { tags, canSubmit } = edit($.props, $.model);
      return $.props.open && canSubmit
        ? $.emit(Action.Save({ tags }))
        : $.model;
    },
  },
  view: (h, state) => {
    const { props } = h;
    const words = wording(props, h.reads.i18n);
    return tagDialog(h, { ...words, open: props.open }, Message.Close(), () =>
      form(h, props, state, words)
    );
  },
});
