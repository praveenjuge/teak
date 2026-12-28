import { Record, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Icon } from "@/components/ui/Icon";
import { smartQueryIcons } from "./smartQueryProps";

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
              "query-chip",
              "query-chip-inline",
              chip.icon === "missing" ? "chip-dashed" : "query-chip-filter"
            )
            .children(
              Icon(h, smartQueryIcons[chip.icon], {
                class: "icon-xs no-shrink",
              }),
              chip.title &&
                h.span.class("muted no-shrink").children(chip.title),
              chip.excluded &&
                h.span
                  .attr("aria-hidden", "true")
                  .class("no-shrink")
                  .children("−"),
              chip.excluded &&
                h.span.class("visually-hidden").children(p.excluded),
              h.span
                .class("one-line", chip.excluded && "muted")
                .attr("dir", "auto")
                .children(chip.label)
            )
        )
      );
  },
});
