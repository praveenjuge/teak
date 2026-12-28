import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { I18n } from "@/lib/i18n";
import { GRID_COLUMNS_TEMPLATE, GRID_GUTTER } from "../grids/gridColumns";
import { skeleton } from "../ui/parts";

const SKELETON_OPACITIES = [
  "fade-95",
  "fade-90",
  "fade-85",
  "fade-80",
  "fade-75",
  "dimmed",
  "fade-65",
  "dimmed-more",
  "fade-55",
  "half-visible",
  "fade-45",
  "fade-40",
  "fade-35",
  "fade-30",
  "fade-25",
  "fade-20",
  "fade-15",
  "fade-10",
  "fade-5",
];

const LINES = [
  "skeleton-text-most",
  "card-skeleton-line",
  "card-skeleton-line-short",
];

/** Cards on their way, in the library's grid. */
export const CardsGrid = Html.component({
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
      .class("card-skeleton-grid")
      .style({
        gap: `${GRID_GUTTER}px`,
        gridTemplateColumns: GRID_COLUMNS_TEMPLATE,
      })
      .children(
        SKELETON_OPACITIES.map((opacity) =>
          h.div.class(opacity).children(
            h.div
              .attr("data-slot", "card")
              .class("card-skeleton")
              .children(
                h.div
                  .class("card-skeleton-lines")
                  .children(LINES.map((size) => skeleton(h, size)))
              )
          )
        )
      ),
});
