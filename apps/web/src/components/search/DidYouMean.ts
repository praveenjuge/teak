import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { I18n } from "@/lib/i18n";

const Event = UiSchema.TaggedEnum({
  UsedSuggestion: { search: Schema.String },
});

/** The search someone may have meant, a press away. */
export const DidYouMean = Html.component({
  name: "DidYouMean",
  props: Schema.Struct({
    class: Schema.optional(Schema.String),
    suggestion: Schema.String,
  }),
  model: Schema.Null,
  message: Event,
  events: Event,
  reads: { i18n: I18n },
}).make({
  init: () => null,
  update: ($, message) => $.emit(message),
  view: (h) => {
    const { suggestion } = h.props;
    // Split the translated template before inserting the user's text so a
    // suggestion containing markup or the placeholder stays plain text.
    const [before, after = ""] = h.reads.i18n
      .t("search.results")
      .markup("didYouMean", {
        suggestion: "{suggestion}",
        link: (text) => text,
      })
      .split("{suggestion}");
    return h.p.class("text-sm", h.props.class).children(
      before,
      h.button
        .attrs({ "data-slot": "button", dir: "auto", type: "button" })
        .class(buttonVariants({ variant: "link" }), "h-auto p-0 font-medium")
        .on("click", Event.UsedSuggestion({ search: suggestion }))
        .children(suggestion),
      after
    );
  },
});
