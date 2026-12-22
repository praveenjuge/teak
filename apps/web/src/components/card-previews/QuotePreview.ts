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
    const mark = h.span
      .attr("aria-hidden", "true")
      .class(
        "text-muted-foreground/20 pointer-events-none absolute font-serif text-6xl leading-none select-none"
      );
    const field = h.textarea
      .attrs({
        "data-slot": "textarea",
        "aria-label": t("cards.types")("quote"),
        placeholder: t("cardPreviews.quote")("placeholder"),
        readonly: p.readOnly ? "" : undefined,
      })
      .class(
        "placeholder:text-muted-foreground flex field-sizing-content transition-[color,box-shadow] outline-none min-h-0 w-auto max-w-full min-w-48 resize-none rounded-none border-0 bg-transparent p-0 text-center text-xl leading-relaxed font-medium italic shadow-none focus-visible:border-0 focus-visible:ring-0 md:text-2xl md:leading-relaxed dark:bg-transparent"
      )
      .value(p.value)
      .on("input", ({ value }) =>
        p.readOnly ? undefined : Change.make({ value })
      );
    return h.div
      .class("flex min-h-full items-center justify-center px-6 py-12")
      .children(
        h.div
          .class("relative w-fit max-w-2xl")
          .children(
            mark.class("-top-8 -left-4").children("“"),
            field,
            mark.class("-right-4 -bottom-12").children("”")
          )
      );
  },
});
