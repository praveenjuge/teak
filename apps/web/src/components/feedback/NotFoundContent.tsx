import { useNavigate } from "@tanstack/react-router";
import { APP_BASE_PATH } from "@teak/shared/webRoutes";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { I18n } from "@/lib/i18n";
import { Wordmark } from "../ui/brand";
import { buttonVariants } from "../ui/buttonVariants";
import { EffectView } from "../ui/EffectView";

const Message = UiSchema.TaggedEnum({ ClickedHome: {} });

const NotFound = Html.component({
  name: "NotFound",
  model: Schema.Null,
  message: Message,
  events: Message,
  reads: { i18n: I18n },
}).make({
  init: () => null,
  update: ($, message) => $.emit(message),
  view: (h) => {
    const t = h.reads.i18n.t("app.notFound");
    return h.div
      .class("flex max-w-xs flex-col items-center gap-6 text-center")
      .children(
        Wordmark(h, "text-foreground h-6 w-auto"),
        h.div
          .class("space-y-2")
          .children(
            h.h1
              .class("text-foreground text-lg font-semibold")
              .children(t("title")),
            h.p
              .class("text-muted-foreground text-base text-balance")
              .children(t("body"))
          ),
        h.a
          .attr("href", APP_BASE_PATH)
          .class(buttonVariants({ className: "min-w-32", size: "lg" }))
          .on(
            "click",
            ({ button, ctrl, shift, alt, meta }) =>
              button !== 0 || ctrl || shift || alt || meta
                ? undefined
                : Message.ClickedHome(),
            { preventDefault: true }
          )
          .children(t("goHome"))
      );
  },
});

export function NotFoundContent() {
  const navigate = useNavigate();
  return (
    <EffectView
      component={NotFound}
      onEmit={() => navigate({ to: "/" })}
      props={{}}
    />
  );
}
