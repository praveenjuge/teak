import { Schema, Stream } from "effect";
import * as Html from "effect/ui/html/Html";
import * as Subscription from "effect/ui/Subscription";
import * as UiSchema from "effect/ui/UiSchema";
import { I18n } from "@/lib/i18n";
import { LogoMark } from "../ui/brand";

const STEPS = [
  "starterCards",
  "photoColors",
  "voiceMemo",
  "searchCheatSheet",
  "moodboard",
] as const;

const Message = UiSchema.TaggedEnum({ Ticked: {} });

/** What a new account sees while its first cards are made. */
export const VaultSetupState = Html.component({
  name: "VaultSetup",
  model: Schema.Struct({ step: Schema.Number }),
  message: Message,
  reads: { i18n: I18n },
}).make({
  init: () => ({ step: 0 }),
  update: ($) => $.evolve({ step: ($.model.step + 1) % STEPS.length }),
  view: (h, { step }) => {
    const t = h.reads.i18n.t("feedback.vaultSetup");
    return h.div
      .attrs({ "aria-live": "polite", role: "status" })
      .class(
        "fade-in animate-in mx-auto flex min-h-[calc(100dvh-10rem)] max-w-xs flex-col items-center justify-center gap-5 pb-16 text-center duration-500 motion-reduce:animate-none"
      )
      .children(
        LogoMark(h, "size-8"),
        h.div
          .attr("aria-hidden", "true")
          .class(
            "bg-muted relative -mt-1 h-0.5 w-30 overflow-hidden rounded-full"
          )
          .children(
            h.span.class(
              "animate-progress-slide bg-foreground absolute inset-y-0 left-0 w-2/5 rounded-full motion-reduce:translate-x-3/4 motion-reduce:animate-none"
            )
          ),
        h.div.class("space-y-1").children(
          h.h3.class("font-medium").children(t("title")),
          h.p
            .key(String(step))
            .attr("aria-hidden", "true")
            .class(
              "fade-in slide-in-from-bottom-1 animate-in text-muted-foreground text-balance duration-300 motion-reduce:animate-none"
            )
            .children(`${t(`steps.${STEPS[step] ?? STEPS[0]}`)}…`)
        )
      );
  },
  subscriptions: () => [
    // `tick` sends one at once; the first step should stay for its turn.
    Subscription.make(
      "step",
      Stream.tick("1600 millis").pipe(
        Stream.drop(1),
        Stream.as(Message.Ticked())
      )
    ),
  ],
});
