import "./open-card.css";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Sparkles } from "vadivam";
import { Icon } from "@/components/ui/Icon";

const Toggle = Schema.TaggedStruct("Toggle", {});
const Copy = Schema.TaggedStruct("Copy", { hex: Schema.String });
export const Insights = Html.component({
  name: "CardInsights",
  props: Schema.Struct({
    summary: Schema.NullOr(Schema.String),
    summaryLabel: Schema.String,
    more: Schema.String,
    less: Schema.String,
    colorsLabel: Schema.String,
    colors: Schema.Array(
      Schema.Struct({ hex: Schema.String, label: Schema.String })
    ),
  }),
  model: Schema.Boolean,
  message: Schema.Union([Toggle, Copy]),
  events: Copy,
}).make({
  init: () => false,
  update: ($, event) => (event._tag === "Toggle" ? !$.model : $.emit(event)),
  view: (h, expanded) => {
    const p = h.props;
    const heading = (title: string, summary: boolean) =>
      h.h3
        .class("card-insights-title")
        .children(summary && Icon(h, Sparkles, { class: "icon-xs" }), title);
    const long = (p.summary?.length ?? 0) > 140;
    return h.div.class("no-box").children(
      p.summary &&
        h.section
          .attr("aria-label", p.summaryLabel)
          .class("stack-sm")
          .children(
            heading(p.summaryLabel, true),
            h.p
              .attr("dir", "auto")
              .class("card-insights-text", long && !expanded && "clamp-2")
              .children(p.summary),
            long &&
              h.button
                .attrs({
                  type: "button",
                  "aria-expanded": expanded ? "true" : "false",
                })
                .class("card-insights-more")
                .on("click", Toggle.make({}))
                .children(expanded ? p.less : p.more)
          ),
      p.colors.length > 0 &&
        h.section
          .attr("aria-label", p.colorsLabel)
          .class("stack-sm")
          .children(
            heading(p.colorsLabel, false),
            h.div.class("wrap").children(
              ...p.colors.map(({ hex, label }) =>
                h.button
                  .key(hex)
                  .style({ backgroundColor: hex })
                  .attrs({
                    "aria-label": label,
                    title: label,
                    type: "button",
                  })
                  .class("card-insights-color")
                  .on("click", Copy.make({ hex }))
              )
            )
          )
    );
  },
});
