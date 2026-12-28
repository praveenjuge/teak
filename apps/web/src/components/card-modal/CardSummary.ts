import "./open-card.css";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Sparkles } from "vadivam";
import { Icon } from "@/components/ui/Icon";

const Toggle = Schema.TaggedStruct("Toggle", {});

/** What Teak says a card is about, cut short until asked for more. */
export const CardSummary = Html.component({
  name: "CardSummary",
  props: Schema.Struct({
    label: Schema.String,
    less: Schema.String,
    more: Schema.String,
    summary: Schema.String,
  }),
  model: Schema.Boolean,
  message: Toggle,
}).make({
  init: () => false,
  update: ($) => !$.model,
  view: (h, expanded) => {
    const { label, less, more, summary } = h.props;
    const long = summary.length > 140;
    return h.section
      .attr("aria-label", label)
      .class("stack-sm")
      .children(
        h.h3
          .class("card-summary-title")
          .children(Icon(h, Sparkles, { class: "icon-xs" }), label),
        h.p
          .attr("dir", "auto")
          .class("card-summary-text", long && !expanded && "clamp-2")
          .children(summary),
        long &&
          h.button
            .attrs({
              type: "button",
              "aria-expanded": expanded ? "true" : "false",
            })
            .class("card-summary-more")
            .on("click", Toggle.make({}))
            .children(expanded ? less : more)
      );
  },
});
