import { useTranslations } from "@teak/i18n/react";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { Plus, Sparkles, X } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import type { CardTagEditor } from "@/hooks/useCardTagEditor";
import { fieldClass, tagDialog, tagInputClass } from "./tagDialog";

const TAG_CHIP_CLASS =
  "inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-l-full border border-r-0 bg-background px-3 font-medium text-sm has-[>svg]:px-2.5 dark:border-input dark:bg-input/30 [&_svg]:size-4 [&_svg]:shrink-0";

interface TagManagementModalProps {
  aiTags: string[];
  editor: Pick<
    CardTagEditor,
    "addTag" | "error" | "input" | "removeAiTag" | "removeTag" | "setInput"
  >;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  userTags: string[];
}

const Action = UiSchema.TaggedEnum({
  Close: {},
  Typed: { value: Schema.String },
  Add: {},
  Remove: { tag: Schema.String, ai: Schema.Boolean },
});
const Tags = Schema.Array(
  Schema.Struct({ name: Schema.String, remove: Schema.String })
);
const Props = Schema.Struct({
  open: Schema.Boolean,
  title: Schema.String,
  close: Schema.String,
  addLabel: Schema.String,
  placeholder: Schema.String,
  addTag: Schema.String,
  yourTags: Schema.String,
  teakTags: Schema.String,
  empty: Schema.String,
  error: Schema.NullOr(Schema.String),
  input: Schema.String,
  userTags: Tags,
  aiTags: Tags,
});
type H = Html.H<typeof Action.Type>;
function chips(h: H, tags: typeof Tags.Type, title: string, ai: boolean) {
  if (!tags.length) {
    return;
  }
  const buttons = tags.map(({ name, remove }) =>
    h.div
      .key(name)
      .class("inline-flex")
      .children(
        h.span.class(TAG_CHIP_CLASS).children(ai && Icon(h, Sparkles), name),
        h.button
          .attrs({
            type: "button",
            "aria-label": remove,
            "data-slot": "button",
          })
          .class(
            buttonVariants({ size: "sm", variant: "outline" }),
            "rounded-l-none"
          )
          .on("click", Action.Remove({ tag: name, ai }))
          .children(Icon(h, X))
      )
  );
  return h.div
    .key(ai ? "teak" : "user")
    .children(
      h.h3.class("text-sm leading-none font-medium").children(title),
      h.div.class("mt-2 flex flex-wrap gap-2").children(buttons)
    );
}
function tagField(h: H, p: typeof Props.Type) {
  const hasTag = Boolean(p.input.trim());
  return h.div.children(
    h.label
      .attr("for", "new-tag")
      .class("text-sm/none font-medium flex items-center gap-2 select-none")
      .children(p.addLabel),
    h.div.class("mt-2 flex gap-2").children(
      h.input
        .attrs({
          id: "new-tag",
          "data-slot": "input",
          autofocus: "",
          maxlength: "100",
          placeholder: p.placeholder,
        })
        .class(fieldClass, tagInputClass, "flex-1")
        .value(p.input)
        .on("input", ({ value }) => Action.Typed({ value }))
        .on(
          "keydown",
          ({ key, composing }: Html.KeyPayload) =>
            !composing && key === "Enter" && hasTag ? Action.Add() : undefined,
          { preventDefault: true }
        ),
      h.button
        .attrs({
          type: "button",
          "aria-label": p.addTag,
          "data-slot": "button",
        })
        .class(buttonVariants({ size: "icon" }))
        .disabled(!hasTag)
        .on("click", Action.Add())
        .children(Icon(h, Plus))
    ),
    p.error &&
      h.p
        .attr("role", "alert")
        .class("text-destructive mt-2 text-sm")
        .children(p.error)
  );
}
const Editor = Html.component({
  name: "TagManagement",
  model: Schema.Struct({}),
  props: Props,
  message: Action,
  events: Action,
}).make({
  init: () => ({}),
  update: ($, action) => $.emit(action),
  view: (h) => {
    const p = h.props;
    return tagDialog(h, p, Action.Close(), () =>
      h.div
        .class("space-y-4")
        .children(
          tagField(h, p),
          chips(h, p.userTags, p.yourTags, false),
          chips(h, p.aiTags, p.teakTags, true),
          !(p.userTags.length || p.aiTags.length) &&
            h.div
              .class("text-muted-foreground py-4 text-center")
              .children(h.p.children(p.empty))
        )
    );
  },
});
export function TagManagementModal({
  aiTags,
  editor,
  open,
  onOpenChange,
  userTags,
}: TagManagementModalProps) {
  const t = useTranslations("modals.tagManagement");
  const ui = useTranslations("ui");
  function onEmit(action: typeof Action.Type) {
    switch (action._tag) {
      case "Close":
        onOpenChange(false);
        return;
      case "Typed":
        editor.setInput(action.value);
        return;
      case "Add":
        editor.addTag();
        return;
      case "Remove":
        if (action.ai) {
          editor.removeAiTag(action.tag);
        } else {
          editor.removeTag(action.tag);
        }
        return;
      default:
        return;
    }
  }
  return (
    <EffectView
      component={Editor}
      onEmit={onEmit}
      props={{
        open,
        title: t("title"),
        close: ui("close"),
        addLabel: t("addLabel"),
        placeholder: t("placeholder"),
        addTag: t("addTag"),
        yourTags: t("yourTags"),
        teakTags: t("teakTags"),
        empty: t("empty"),
        error: editor.error,
        input: editor.input,
        userTags: userTags.map((tag) => ({
          name: tag,
          remove: t("removeUserTag", { tag }),
        })),
        aiTags: aiTags.map((tag) => ({
          name: tag,
          remove: t("removeTeakTag", { tag }),
        })),
      }}
    />
  );
}
