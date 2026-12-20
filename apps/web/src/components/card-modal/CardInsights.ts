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
        .class(
          "text-muted-foreground flex h-5 items-center gap-1 text-xs font-medium"
        )
        .children(summary && Icon(h, Sparkles, { class: "size-3" }), title);
    const long = (p.summary?.length ?? 0) > 140;
    return h.div.class("contents").children(
      p.summary &&
        h.section
          .attr("aria-label", p.summaryLabel)
          .class("space-y-1.5")
          .children(
            heading(p.summaryLabel, true),
            h.p
              .attr("dir", "auto")
              .class(
                "text-foreground/80 text-sm leading-relaxed break-words whitespace-pre-wrap",
                long && !expanded && "line-clamp-2"
              )
              .children(p.summary),
            long &&
              h.button
                .attrs({
                  type: "button",
                  "aria-expanded": expanded ? "true" : "false",
                })
                .class(
                  "text-muted-foreground hover:text-foreground text-xs font-medium"
                )
                .on("click", Toggle.make({}))
                .children(expanded ? p.less : p.more)
          ),
      p.colors.length > 0 &&
        h.section
          .attr("aria-label", p.colorsLabel)
          .class("space-y-1.5")
          .children(
            heading(p.colorsLabel, false),
            h.div.class("flex flex-wrap gap-1.5").children(
              ...p.colors.map(({ hex, label }) =>
                h.button
                  .key(hex)
                  .style({ backgroundColor: hex })
                  .attrs({
                    "aria-label": label,
                    title: label,
                    type: "button",
                  })
                  .class(
                    "group/swatch focus-visible:ring-ring focus-visible:ring-offset-background relative size-6 rounded-full shadow-[inset_0_0_0_1px_rgb(0_0_0/0.12)] transition-transform outline-none hover:scale-110 focus-visible:ring-2 focus-visible:ring-offset-2"
                  )
                  .on("click", Copy.make({ hex }))
              )
            )
          )
    );
  },
});
