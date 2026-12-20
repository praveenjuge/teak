import { useTranslations } from "@teak/i18n/react";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { EffectView } from "@/components/ui/EffectView";
import type { ClientCard, GetCurrentValue } from "@/lib/cardTypes";

interface QuotePreviewProps {
  card: ClientCard;
  getCurrentValue?: GetCurrentValue;
  onContentChange: (content: string) => void;
  readOnly?: boolean;
}

const Change = Schema.TaggedStruct("Change", { value: Schema.String });
const Quote = Html.component({
  name: "QuotePreview",
  props: Schema.Struct({
    value: Schema.String,
    label: Schema.String,
    placeholder: Schema.String,
    readOnly: Schema.Boolean,
  }),
  model: Schema.Null,
  message: Change,
  events: Change,
}).make({
  init: () => null,
  update: ($, event) => $.emit(event),
  view: (h) => {
    const p = h.props;
    const mark = h.span
      .attr("aria-hidden", "true")
      .class(
        "text-muted-foreground/20 pointer-events-none absolute font-serif text-6xl leading-none select-none"
      );
    const field = h.textarea
      .attrs({
        "data-slot": "textarea",
        "aria-label": p.label,
        placeholder: p.placeholder,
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
export function QuotePreview({
  card,
  onContentChange,
  getCurrentValue,
  readOnly = false,
}: QuotePreviewProps) {
  const t = useTranslations("cardPreviews.quote");
  const tTypes = useTranslations("cards.types");
  const currentContent = getCurrentValue
    ? getCurrentValue("content")
    : card.content;

  return (
    <EffectView
      component={Quote}
      onEmit={({ value }) => onContentChange(value)}
      props={{
        value: currentContent || "",
        label: tTypes("quote"),
        placeholder: t("placeholder"),
        readOnly,
      }}
    />
  );
}
