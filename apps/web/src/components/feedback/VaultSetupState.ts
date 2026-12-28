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
      .class("appear vault-setup")
      .children(
        LogoMark(h, "icon-xl"),
        h.div
          .attr("aria-hidden", "true")
          .class("vault-setup-track")
          .children(h.span.class("vault-setup-bar")),
        h.div.class("stack-xs").children(
          h.h3.class("medium").children(t("title")),
          h.p
            .key(String(step))
            .attr("aria-hidden", "true")
            .class("appear vault-setup-step")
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
