import { Record, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Icon } from "@/components/ui/Icon";
import { smartQueryIcons } from "./useSmartQueryChips";

const Chip = Schema.Struct({
  icon: Schema.Literals(Record.keys(smartQueryIcons)),
  label: Schema.String,
  title: Schema.optional(Schema.String),
  excluded: Schema.optional(Schema.Boolean),
});
export const SmartQueryProps = Schema.Struct({
  chips: Schema.Array(Chip),
  excluded: Schema.String,
  inline: Schema.Boolean,
  label: Schema.String,
  query: Schema.String,
  className: Schema.String,
});
export const SmartQueryChips = Html.component({
  name: "SmartFolderQuery",
  model: Schema.Null,
  message: Schema.Never,
  props: SmartQueryProps,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => {
    const p = h.props;
    return h.ul
      .attrs({
        "aria-label": p.label,
        "data-inline": p.inline ? "true" : undefined,
        title: p.query,
      })
      .class(p.className)
      .children(
        p.chips.map((chip) =>
          h.li
            .class(
              "inline-flex h-6 max-w-[min(18rem,100%)] shrink-0 items-center gap-1 rounded-md px-2 text-xs",
              "in-data-[inline]:max-w-40 in-data-[inline]:min-w-10 in-data-[inline]:shrink in-data-[inline]:px-1.5",
              chip.icon === "missing"
                ? "text-muted-foreground border border-dashed"
                : "bg-secondary in-data-[inline]:bg-foreground/[0.06] in-data-[inline]:text-muted-foreground text-secondary-foreground"
            )
            .children(
              Icon(h, smartQueryIcons[chip.icon], { class: "size-3 shrink-0" }),
              chip.title &&
                h.span
                  .class("text-muted-foreground shrink-0")
                  .children(chip.title),
              chip.excluded &&
                h.span
                  .attr("aria-hidden", "true")
                  .class("shrink-0")
                  .children("−"),
              chip.excluded && h.span.class("sr-only").children(p.excluded),
              h.span
                .class("truncate", chip.excluded && "text-muted-foreground")
                .attr("dir", "auto")
                .children(chip.label)
            )
        )
      );
  },
});
