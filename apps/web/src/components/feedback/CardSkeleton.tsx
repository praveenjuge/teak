import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { I18n } from "@/lib/i18n";
import { GRID_COLUMNS_TEMPLATE, GRID_GUTTER } from "../grids/gridColumns";
import { EffectView } from "../ui/EffectView";

const SKELETON_OPACITIES = [
  "opacity-95",
  "opacity-90",
  "opacity-85",
  "opacity-80",
  "opacity-75",
  "opacity-70",
  "opacity-65",
  "opacity-60",
  "opacity-55",
  "opacity-50",
  "opacity-45",
  "opacity-40",
  "opacity-35",
  "opacity-30",
  "opacity-25",
  "opacity-20",
  "opacity-15",
  "opacity-10",
  "opacity-5",
];

const LINES = ["h-4 w-3/4", "h-3 w-full", "h-3 w-5/6"];

const CardsGrid = Html.component({
  name: "CardsGridSkeleton",
  model: Schema.Null,
  message: Schema.Never,
  reads: { i18n: I18n },
}).make({
  init: () => null,
  update: () => null,
  view: (h) =>
    h.div
      .attrs({
        "aria-label": h.reads.i18n.t("feedback.cardsGrid")("loading"),
        role: "status",
      })
      .class("grid items-start")
      .style({
        gap: `${GRID_GUTTER}px`,
        gridTemplateColumns: GRID_COLUMNS_TEMPLATE,
      })
      .children(
        SKELETON_OPACITIES.map((opacity) =>
          h.div.class(opacity).children(
            h.div
              .attr("data-slot", "card")
              .class(
                "bg-card flex aspect-[4/3] flex-col gap-6 rounded-2xl border p-4"
              )
              .children(
                h.div
                  .class("space-y-3")
                  .children(
                    LINES.map((size) =>
                      h.div
                        .attr("data-slot", "skeleton")
                        .class("bg-accent animate-pulse rounded-md", size)
                    )
                  )
              )
          )
        )
      ),
});

export function CardsGridSkeleton() {
  return <EffectView component={CardsGrid} props={{}} />;
}
