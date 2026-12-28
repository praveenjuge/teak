import "./previews.css";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { I18n } from "@/lib/i18n";

const Change = Schema.TaggedStruct("Change", { value: Schema.String });
/** A quote between large marks, edited in place. */
export const QuotePreview = Html.component({
  name: "QuotePreview",
  props: Schema.Struct({
    readOnly: Schema.Boolean,
    value: Schema.String,
  }),
  model: Schema.Null,
  message: Change,
  events: Change,
  reads: { i18n: I18n },
}).make({
  init: () => null,
  update: ($, event) => $.emit(event),
  view: (h) => {
    const p = h.props;
    const { t } = h.reads.i18n;
    const mark = h.span.attr("aria-hidden", "true").class("quote-mark");
    const field = h.textarea
      .attrs({
        "data-slot": "textarea",
        "aria-label": t("cards.types")("quote"),
        placeholder: t("cardPreviews.quote")("placeholder"),
        readonly: p.readOnly ? "" : undefined,
      })
      .class("quote-field")
      .value(p.value)
      .on("input", ({ value }) =>
        p.readOnly ? undefined : Change.make({ value })
      );
    return h.div
      .class("quote-preview")
      .children(
        h.div
          .class("quote-preview-body")
          .children(
            mark.class("quote-mark-open").children("“"),
            field,
            mark.class("quote-mark-close").children("”")
          )
      );
  },
});
