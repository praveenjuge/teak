import { useTranslations } from "@teak/i18n/react";
import { MAX_BULK_TAGS, MAX_TAG_NAME_LENGTH } from "@teak/shared/tags";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { useId } from "react";
import {
  fieldClass,
  tagDialog,
  tagInputClass,
} from "@/components/tags/tagDialog";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { EffectView } from "@/components/ui/EffectView";
import { explainInvalidTagEdit, parseTagList } from "@/lib/cardTags";

interface BulkTagsDialogProps {
  mode: "add" | "remove";
  onOpenChange: (open: boolean) => void;
  onSubmit: (tags: string[]) => void;
  open: boolean;
  selectedCount: number;
  suggestions?: string[];
}

const Props = Schema.Struct({
  open: Schema.Boolean,
  mode: Schema.Literals(["add", "remove"]),
  suggestions: Schema.Array(Schema.String),
  title: Schema.String,
  description: Schema.String,
  close: Schema.String,
  cancel: Schema.String,
  submit: Schema.String,
  label: Schema.String,
  placeholder: Schema.String,
  inputId: Schema.String,
  tooLong: Schema.String,
  tooMany: Schema.String,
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
type H = Html.H<typeof Message.Type>;
type Data = typeof Props.Type;
type State = typeof Model.Type;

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
  const problem = invalid ? p[invalid.kind] : null;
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
function form(h: H, p: Data, state: State) {
  const { problem, canSubmit } = edit(p, state);
  const field = h.div.class("space-y-2").children(
    h.label.attr("for", p.inputId).class("sr-only").children(p.label),
    h.input
      .attrs({
        id: p.inputId,
        autofocus: "",
        placeholder: p.placeholder,
        "data-slot": "input",
      })
      .class(fieldClass, tagInputClass)
      .value(state.input)
      .on("input", ({ value }) => Message.Typed({ value })),
    problem &&
      h.p
        .attr("role", "alert")
        .class("text-destructive text-sm")
        .children(problem)
  );
  const footer = h.div
    .attr("data-slot", "dialog-footer")
    .class("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end")
    .children(
      h.button
        .attrs({ type: "button", "data-slot": "button" })
        .class(buttonVariants({ variant: "outline" }))
        .on("click", Message.Close())
        .children(p.cancel),
      h.button
        .attrs({ type: "submit", "data-slot": "button" })
        .class(buttonVariants())
        .disabled(!canSubmit)
        .children(p.submit)
    );
  return h.form
    .class("space-y-4")
    .on("submit", Message.Submit(), { preventDefault: true })
    .children(choices(h, p, state.picked), field, footer);
}
const empty = () => ({ input: "", picked: [] });
const BulkEditor = Html.component({
  name: "BulkTags",
  props: Props,
  model: Model,
  message: Message,
  events: Action,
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
  view: (h, state) =>
    tagDialog(h, h.props, Message.Close(), () => form(h, h.props, state)),
});
export function BulkTagsDialog({
  mode,
  open,
  onOpenChange,
  onSubmit,
  selectedCount,
  suggestions = [],
}: BulkTagsDialogProps) {
  const t = useTranslations("selection.tagsDialog");
  const tc = useTranslations("common");
  const ui = useTranslations("ui");
  const inputId = useId();
  const isAdd = mode === "add";
  return (
    <EffectView
      component={BulkEditor}
      onEmit={(action) => {
        onOpenChange(false);
        if (action._tag === "Save") {
          onSubmit([...action.tags]);
        }
      }}
      props={{
        mode,
        open,
        suggestions,
        inputId,
        title: isAdd
          ? t("addTitle", { count: selectedCount })
          : t("removeTitle", { count: selectedCount }),
        description: isAdd ? t("addDescription") : t("removeDescription"),
        label: t("label"),
        cancel: tc("cancel"),
        close: ui("close"),
        placeholder: isAdd ? t("addPlaceholder") : t("removePlaceholder"),
        submit: isAdd ? t("addSubmit") : t("removeSubmit"),
        tooLong: t("tagTooLong", { max: MAX_TAG_NAME_LENGTH }),
        tooMany: t("tooManyTags", { max: MAX_BULK_TAGS }),
      }}
    />
  );
}
