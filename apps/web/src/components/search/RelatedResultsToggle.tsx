import { useTranslations } from "@teak/i18n/react";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { EffectView } from "@/components/ui/EffectView";

export interface RelatedResultsToggleProps {
  onShowRelatedChange: (show: boolean) => void;
  showRelated: boolean;
}

const Toggle = Schema.TaggedStruct("Toggle", {});
const RelatedToggle = Html.component({
  name: "RelatedResultsToggle",
  props: Schema.Struct({ label: Schema.String, showRelated: Schema.Boolean }),
  model: Schema.Struct({}),
  message: Toggle,
  events: Toggle,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) =>
    h.div.class("mb-3 flex min-h-7 items-center").children(
      h.button
        .attrs({
          "data-slot": "button",
          type: "button",
          "aria-pressed": h.props.showRelated ? "false" : "true",
        })
        .class(
          buttonVariants({ size: "sm", variant: "ghost" }),
          "text-muted-foreground h-7 px-2"
        )
        .on("click", Toggle.make({}))
        .children(h.props.label)
    ),
});

/** Shows or hides the cards a search found by meaning only. */
export function RelatedResultsToggle({
  onShowRelatedChange,
  showRelated,
}: RelatedResultsToggleProps) {
  const t = useTranslations("search.results");
  return (
    <EffectView
      component={RelatedToggle}
      onEmit={() => onShowRelatedChange(!showRelated)}
      props={{
        showRelated,
        label: showRelated ? t("hideRelated") : t("showRelated"),
      }}
    />
  );
}
