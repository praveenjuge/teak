import { useIntlLocale, useTranslations } from "@teak/i18n/react";
import {
  PRO_MONTHLY_PRICE_CENTS,
  PRO_YEARLY_PRICE_CENTS,
} from "@teak/shared/constants";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { Check } from "vadivam";
import { yearlySavingsPercent } from "../../constants/billing";
import { buttonVariants } from "../ui/buttonVariants";
import { EffectView } from "../ui/EffectView";
import { Icon } from "../ui/Icon";
import { billingSpinner } from "./CustomerPortalButton";
import { planOption } from "./PlanOption";
import type { PlanCheckout } from "./PlanSettings";

const PRO_FEATURE_KEYS = [
  "unlimitedCards",
  "unlimitedStorage",
  "summaryAndTags",
  "audioTranscription",
  "browserExtensions",
  "apps",
  "apiAndMcp",
] as const;

export function useProFeatures() {
  const t = useTranslations("settings.subscription");
  return PRO_FEATURE_KEYS.map((feature) => t(`features.${feature}`));
}

export function proFeatureList<M>(h: Html.H<M>, features: readonly string[]) {
  return h.ul
    .class("grid grid-cols-1 gap-x-6 gap-y-2.5 px-4 py-4 sm:grid-cols-2")
    .children(
      features.map((feature) =>
        h.li
          .class("text-muted-foreground flex items-center gap-2 text-sm")
          .children(
            Icon(h, Check, {
              class: "text-primary size-3.5 shrink-0",
              strokeWidth: 2.5,
            }),
            h.span.children(feature)
          )
      )
    );
}

export function caption<M>(h: Html.H<M>, id: string, title: string) {
  return h.div
    .class("flex min-h-7 flex-wrap items-center justify-between gap-x-3 px-1")
    .children(
      h.h3
        .attr("id", id)
        .class("text-muted-foreground text-[13px] leading-5 font-medium")
        .children(title)
    );
}

const Message = UiSchema.TaggedEnum({
  Select: { planId: Schema.String },
  Checkout: {},
});
const Upgrade = Html.component({
  name: "Upgrade",
  model: Schema.Struct({ selected: Schema.String }),
  props: Schema.Struct({
    loading: Schema.Boolean,
    loadingLabel: Schema.String,
    title: Schema.String,
    choose: Schema.String,
    features: Schema.Array(Schema.String),
    everything: Schema.String,
    cancel: Schema.String,
    checkout: Schema.String,
    plans: Schema.Array(
      Schema.Struct({
        planId: Schema.String,
        title: Schema.String,
        price: Schema.String,
        intervalLabel: Schema.String,
        badge: Schema.optional(Schema.String),
      })
    ),
  }),
  message: Message,
  events: Schema.TaggedStruct("Checkout", { planId: Schema.String }),
}).make({
  init: ($) => ({ selected: $.props.plans[0].planId }),
  update: {
    Select: ($, { planId }) => $.evolve({ selected: planId }),
    Checkout: ($) => $.emit({ _tag: "Checkout", planId: $.model.selected }),
  },
  view: (h, { selected }) => {
    const p = h.props;
    return h.section
      .attrs({
        "aria-labelledby": "upgrade-title",
        "data-slot": "settings-section",
        id: "upgrade",
      })
      .class("scroll-mt-20 space-y-2")
      .children(
        caption(h, "upgrade-title", p.title),
        h.fieldset.class("grid grid-cols-1 gap-3 sm:grid-cols-2").children(
          h.legend.class("sr-only").children(p.choose),
          p.plans.map((plan) =>
            planOption(
              h,
              plan,
              plan.planId === selected,
              p.loading,
              Message.Select({ planId: plan.planId })
            )
          )
        ),
        h.div
          .attr("data-slot", "settings-group")
          .class("bg-card divide-y overflow-hidden rounded-xl border mt-3")
          .children(
            h.div.children(
              h.p
                .class(
                  "text-muted-foreground px-4 pt-4 text-[13px] leading-5 font-medium"
                )
                .children(p.everything),
              proFeatureList(h, p.features)
            ),
            h.div
              .class(
                "flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              )
              .children(
                h.span
                  .class("text-muted-foreground text-[13px]")
                  .children(p.cancel),
                h.button
                  .attrs({ type: "button", "data-slot": "button" })
                  .disabled(p.loading)
                  .on("click", Message.Checkout())
                  .class(buttonVariants())
                  .children(
                    p.loading ? billingSpinner(h, p.loadingLabel) : p.checkout
                  )
              )
          )
      );
  },
});

export function UpgradeCard({
  loadingPlanId,
  monthlyPlanId,
  onCheckout,
  yearlyPlanId,
}: PlanCheckout) {
  const t = useTranslations("settings.subscription");
  const ui = useTranslations("ui");
  const locale = useIntlLocale();
  const price = (amount: number) =>
    amount ? `$${(amount / 100).toLocaleString(locale)}` : "--";
  return (
    <EffectView
      component={Upgrade}
      onEmit={({ planId }) => onCheckout(planId)}
      props={{
        loading: loadingPlanId !== null,
        loadingLabel: ui("loading"),
        title: t("title"),
        choose: t("choosePlan"),
        features: useProFeatures(),
        everything: t("everythingInPro"),
        cancel: t("cancelAnytime"),
        checkout: t("continueToCheckout"),
        plans: [
          {
            planId: yearlyPlanId,
            title: t("yearly"),
            price: price(PRO_YEARLY_PRICE_CENTS),
            intervalLabel: t("perYear"),
            badge: t("bestValue", { percent: yearlySavingsPercent() }),
          },
          {
            planId: monthlyPlanId,
            title: t("monthly"),
            price: price(PRO_MONTHLY_PRICE_CENTS),
            intervalLabel: t("perMonth"),
          },
        ],
      }}
    />
  );
}
