import { useIntlLocale, useTranslations } from "@teak/i18n/react";
import { FREE_TIER_LIMIT } from "@teak/shared/constants";
import { Effect, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import type * as View from "effect/ui/View";
import { useState } from "react";
import { Sparkles } from "vadivam";
import { fire } from "../../lib/scoped";
import { badgeVariants } from "../ui/badge";
import { EffectView } from "../ui/EffectView";
import { Icon } from "../ui/Icon";
import { customerPortalButton } from "./CustomerPortalButton";
import { usageMeter } from "./PlanOption";
import {
  caption,
  proFeatureList,
  UpgradeCard,
  useProFeatures,
} from "./SubscriptionSection";

export interface PlanCheckout {
  loadingPlanId: string | null;
  monthlyPlanId: string;
  onCheckout: (planId: string) => void;
  yearlyPlanId: string;
}
interface PlanSettingsProps {
  accountLoading: boolean;
  cardCount: number;
  checkout: PlanCheckout;
  /** When a cancelled Pro plan stops (ISO 8601), or null while it renews. */
  endsAt?: string | null;
  finishingUpgrade?: boolean;
  hasPremium?: boolean;
  onCreateCustomerPortal: () => Effect.Effect<void>;
}

const Portal = Schema.TaggedStruct("Portal", {});
const Props = Schema.Struct({
  title: Schema.String,
  loading: Schema.Boolean,
  pro: Schema.Boolean,
  current: Schema.String,
  ends: Schema.NullOr(Schema.String),
  badge: Schema.String,
  usageLabel: Schema.String,
  usage: Schema.String,
  count: Schema.Number,
  remaining: Schema.String,
  limitReached: Schema.String,
  billingTitle: Schema.String,
  portal: Schema.String,
  opening: Schema.Boolean,
  loadingLabel: Schema.String,
  eyebrow: Schema.String,
  heroTitle: Schema.String,
  thanks: Schema.String,
  features: Schema.Array(Schema.String),
  included: Schema.String,
  finishing: Schema.NullOr(Schema.String),
});
type Data = typeof Props.Type;
type H = Html.H<typeof Portal.Type>;
type Content = View.Input<typeof Portal.Type>;
const GROUP = "bg-card divide-y overflow-hidden rounded-xl border";
function row(
  h: H,
  title: string,
  action?: Content,
  description?: Content,
  id?: string
) {
  const heading = id ? h.h3.attr("id", id) : h.div;
  return h.div
    .attr("data-slot", "settings-row")
    .class(
      "fallback:min-h-14 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5"
    )
    .children(
      h.div
        .class("flex min-w-0 flex-1 basis-24 items-center gap-3")
        .children(
          h.div
            .class("min-w-0 flex-1")
            .children(
              heading.class("text-sm leading-5 font-normal").children(title),
              description &&
                h.div
                  .class("text-muted-foreground text-[13px] leading-5")
                  .children(description)
            )
        ),
      action &&
        h.div
          .class("flex max-w-full shrink-0 flex-wrap items-center gap-2")
          .children(action)
    );
}

function hero(h: H, p: Data) {
  return h.div
    .class(
      "fade-in-0 animate-in bg-card flex items-center gap-4 rounded-xl border px-5 py-5 duration-300"
    )
    .children(
      h.span
        .attr("aria-hidden", "true")
        .class(
          "border-primary/35 text-primary flex size-10 shrink-0 items-center justify-center rounded-[10px] border"
        )
        .children(Icon(h, Sparkles, { class: "size-5", strokeWidth: 1.6 })),
      h.div
        .class("min-w-0")
        .children(
          h.p
            .class(
              "text-primary text-[11px] leading-4 font-semibold tracking-[0.12em] uppercase"
            )
            .children(p.eyebrow),
          h.p
            .class("mt-0.5 text-[17px] leading-6 font-semibold tracking-tight")
            .children(p.heroTitle),
          h.p
            .class("text-muted-foreground text-[13px] leading-5")
            .children(p.thanks)
        )
    );
}

function usage(h: H, p: Data) {
  if (p.loading) {
    return h.span
      .attr("aria-hidden", "true")
      .class("flex items-center gap-3")
      .children(
        ["h-1.5", "h-4"].map((size) =>
          h.span
            .attr("data-slot", "setting-value-skeleton")
            .class("bg-muted mx-0 w-24 block animate-pulse rounded-full", size)
        )
      );
  }
  return p.pro
    ? h.span.class("text-muted-foreground text-sm").children(p.usage)
    : usageMeter(h, p);
}

function currentPlan(h: H, p: Data) {
  const free = !(p.loading || p.pro);
  const full = p.count >= FREE_TIER_LIMIT;
  const badge =
    !p.loading &&
    h.span
      .attr("data-slot", "badge")
      .class(
        badgeVariants({ variant: p.pro ? "default" : "outline" }),
        "fade-in-0 animate-in duration-300"
      )
      .children(p.badge);
  return h.section
    .attrs({ "aria-labelledby": "current-plan-title", id: "current-plan" })
    .class("scroll-mt-20")
    .children(
      h.div
        .attr("data-slot", "settings-group")
        .class(GROUP)
        .children(
          row(h, p.current, badge, p.ends, "current-plan-title"),
          row(
            h,
            p.usageLabel,
            usage(h, p),
            free &&
              h.span.class(full && "text-destructive").children(p.remaining)
          ),
          free &&
            full &&
            h.p
              .attr("role", "status")
              .class("text-destructive px-4 py-2.5 text-[13px] leading-5")
              .children(p.limitReached),
          p.pro &&
            row(
              h,
              p.billingTitle,
              customerPortalButton(
                h,
                p.portal,
                p.opening,
                p.loadingLabel,
                Portal.make({})
              )
            )
        )
    );
}

const Plan = Html.component({
  name: "Plan",
  model: Schema.Struct({}),
  props: Props,
  message: Portal,
  events: Portal,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) => {
    const p = h.props;
    return h.div.class("contents").children(
      h.h2
        .class("pb-6 text-[22px] leading-7 font-semibold tracking-tight")
        .children(p.title),
      h.div.class("flex flex-col gap-7").children(
        p.pro && hero(h, p),
        currentPlan(h, p),
        p.pro &&
          h.section
            .attrs({
              "aria-labelledby": "pro-features-title",
              id: "pro-features",
            })
            .class("space-y-2")
            .children(
              caption(h, "pro-features-title", p.included),
              h.div
                .attr("data-slot", "settings-group")
                .class(GROUP)
                .children(proFeatureList(h, p.features))
            ),
        p.finishing &&
          h.p
            .attr("role", "status")
            .class(
              "bg-card text-muted-foreground rounded-xl border px-5 py-4 text-[13px] leading-5"
            )
            .children(p.finishing)
      )
    );
  },
});

export function PlanSettings({
  accountLoading,
  cardCount,
  checkout,
  endsAt,
  finishingUpgrade,
  hasPremium,
  onCreateCustomerPortal,
}: PlanSettingsProps) {
  const t = useTranslations("settings.plan");
  const pages = useTranslations("settings.pages");
  const content = useTranslations("settings.content");
  const ui = useTranslations("ui");
  const locale = useIntlLocale();
  const [opening, setOpening] = useState(false);
  const pro = !accountLoading && Boolean(hasPremium);
  const free = !(accountLoading || hasPremium);
  const ending = pro && endsAt ? new Date(endsAt) : null;
  const open = () => {
    if (!pro || opening) {
      return;
    }
    setOpening(true);
    fire(
      onCreateCustomerPortal().pipe(
        Effect.ensuring(Effect.sync(() => setOpening(false)))
      )
    );
  };
  const data: Data = {
    title: pages("plan.title"),
    loading: accountLoading,
    pro,
    current: t("currentTitle"),
    ends: ending
      ? t("endsOn", {
          date: ending.toLocaleDateString(locale, { dateStyle: "long" }),
        })
      : null,
    badge: pro ? content("pro") : content("freePlan"),
    usageLabel: t("usageLabel"),
    count: cardCount,
    usage: pro
      ? t("unlimited", { count: cardCount })
      : t("usage", {
          count: cardCount.toLocaleString(locale),
          limit: FREE_TIER_LIMIT.toLocaleString(locale),
        }),
    remaining:
      cardCount >= FREE_TIER_LIMIT
        ? t("limitReachedShort")
        : t("remaining", { count: FREE_TIER_LIMIT - cardCount }),
    limitReached: t("limitReached"),
    billingTitle: t("billingTitle"),
    portal: ending ? t("keepPro") : content("manageSubscription"),
    opening,
    loadingLabel: ui("loading"),
    eyebrow: t("proEyebrow"),
    heroTitle: t("proTitle"),
    thanks: t("proThanks"),
    features: useProFeatures(),
    included: t("includedTitle"),
    finishing: free && finishingUpgrade ? t("finishingUpgrade") : null,
  };
  return (
    <>
      <EffectView component={Plan} onEmit={open} props={data} />
      {free && !finishingUpgrade ? (
        <div className="mt-7">
          <UpgradeCard {...checkout} />
        </div>
      ) : null}
    </>
  );
}
