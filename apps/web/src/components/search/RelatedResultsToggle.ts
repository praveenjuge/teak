import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { I18n } from "@/lib/i18n";

const Event = UiSchema.TaggedEnum({ ToggledRelated: {} });

/** Shows or hides the cards a search found by meaning only. */
export const RelatedResultsToggle = Html.component({
  name: "RelatedResultsToggle",
  props: Schema.Struct({ showRelated: Schema.Boolean }),
  model: Schema.Null,
  message: Event,
  events: Event,
  reads: { i18n: I18n },
}).make({
  init: () => null,
  update: ($, message) => $.emit(message),
  view: (h) => {
    const { showRelated } = h.props;
    return h.div.class("mb-3 flex min-h-7 items-center").children(
      h.button
        .attrs({
          "data-slot": "button",
          type: "button",
          "aria-pressed": showRelated ? "false" : "true",
        })
        .class(
          buttonVariants({ size: "sm", variant: "ghost" }),
          "text-muted-foreground -ms-2 h-7 px-2"
        )
        .on("click", Event.ToggledRelated())
        .children(
          h.reads.i18n.t("search.results")(
            showRelated ? "hideRelated" : "showRelated"
          )
        )
    );
  },
});
