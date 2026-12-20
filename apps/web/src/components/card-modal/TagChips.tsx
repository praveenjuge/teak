import { useTranslations } from "@teak/i18n/react";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Plus, X } from "vadivam";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import type { CardTagsControl } from "./CardMetadataPanel";

const chipRemoveClass =
  "flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-foreground/10 hover:text-foreground pointer-fine:absolute pointer-fine:-top-1.5 pointer-fine:-right-1.5 pointer-fine:rounded-full pointer-fine:bg-foreground pointer-fine:text-background pointer-fine:opacity-0 pointer-fine:shadow-sm pointer-fine:transition-opacity pointer-fine:hover:bg-foreground pointer-fine:hover:text-background pointer-fine:focus-visible:opacity-100 pointer-fine:group-hover/tag:opacity-100 [&_svg]:size-3 pointer-fine:[&_svg]:size-2.5";

const Select = Schema.TaggedStruct("Select", { tag: Schema.String });
const Accept = Schema.TaggedStruct("Accept", { tag: Schema.String });
const Remove = Schema.TaggedStruct("Remove", {
  tag: Schema.String,
  suggested: Schema.Boolean,
});
const Action = Schema.Union([Select, Accept, Remove]);
const Chips = Html.component({
  name: "CardTagChips",
  props: Schema.Struct({
    items: Schema.Array(
      Schema.Struct({
        tag: Schema.String,
        suggested: Schema.Boolean,
        hint: Schema.String,
        accept: Schema.NullOr(Schema.String),
        remove: Schema.NullOr(Schema.String),
      })
    ),
  }),
  model: Schema.Struct({}),
  message: Action,
  events: Action,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) =>
    h.div.class("contents").children(
      ...h.props.items.map(({ tag, suggested, hint, accept, remove }) =>
        h.span
          .key(tag)
          .class(
            suggested
              ? "group/tag text-muted-foreground outline-border relative inline-flex h-6 max-w-full items-center gap-1 rounded-md pr-1 pl-1.5 text-sm outline-1 -outline-offset-1 outline-dashed pointer-fine:pr-2"
              : "group/tag bg-secondary text-secondary-foreground relative inline-flex h-6 max-w-full items-center gap-0.5 rounded-md pr-1 pl-2 text-sm pointer-fine:pr-2"
          )
          .children(
            accept
              ? h.button
                  .attrs({ type: "button", title: hint, "aria-label": accept })
                  .class(
                    "hover:text-foreground inline-flex min-w-0 items-center gap-1"
                  )
                  .on("click", Accept.make({ tag }))
                  .children(
                    Icon(h, Plus, { class: "size-3 shrink-0" }),
                    h.span.attr("dir", "auto").class("truncate").children(tag)
                  )
              : h.button
                  .attrs({ type: "button", title: hint, dir: "auto" })
                  .class(
                    "truncate hover:underline hover:underline-offset-2",
                    suggested && "hover:text-foreground"
                  )
                  .on("click", Select.make({ tag }))
                  .children(tag),
            remove
              ? h.button
                  .attrs({ type: "button", "aria-label": remove })
                  .class(chipRemoveClass)
                  .on("click", Remove.make({ tag, suggested }))
                  .children(Icon(h, X))
              : null
          )
      )
    ),
});

export function TagChips({
  tags,
  userTags,
  aiTags,
  onTagClick,
  readOnly,
}: {
  tags: CardTagsControl;
  userTags: readonly string[];
  aiTags: readonly string[];
  onTagClick?: (tag: string) => void;
  readOnly: boolean;
}) {
  const t = useTranslations("cardModal.panel");
  if (!(userTags.length || aiTags.length)) {
    return null;
  }
  const canAccept = !readOnly && tags.acceptAiTag;
  return (
    <EffectView
      component={Chips}
      onEmit={(event) => {
        if (event._tag === "Select") {
          onTagClick?.(event.tag);
          return;
        }
        if (readOnly) {
          return;
        }
        if (event._tag === "Accept") {
          tags.acceptAiTag?.(event.tag);
        } else if (event.suggested) {
          tags.removeAiTag(event.tag);
        } else {
          tags.removeTag(event.tag);
        }
      }}
      props={{
        items: [
          ...userTags.map((tag) => ({
            tag,
            suggested: false,
            hint: t("showTagged", { tag }),
            accept: null,
            remove: readOnly ? null : t("removeTag", { tag }),
          })),
          ...aiTags.map((tag) => ({
            tag,
            suggested: true,
            hint: canAccept
              ? t("keepTagHint", { tag })
              : t("teakTagHint", { tag }),
            accept: canAccept ? t("keepTag", { tag }) : null,
            remove: readOnly ? null : t("removeTeakTag", { tag }),
          })),
        ],
      }}
    />
  );
}
