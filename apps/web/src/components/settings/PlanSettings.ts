import type { TeakTranslator } from "@teak/shared/i18n";
import { captureEvent } from "@teak/shared/telemetry/analytics";
import { captureClientException } from "@teak/shared/telemetry/clientTelemetry";
import {
  FREE_TIER_LIMIT,
  PRO_MONTHLY_PRICE_CENTS,
  PRO_YEARLY_PRICE_CENTS,
} from "@teak/shared/constants";
import { getPolarPlanIds } from "@teak/shared/account/polarPlans";
import { Cause, Effect, Layer, Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { Check, Sparkles } from "vadivam";
import { yearlySavingsPercent } from "@/constants/billing";
import { TOAST_IDS } from "@/constants/toast";
import { v1Mutation } from "@/lib/appQueries";
import { dataOf } from "@/lib/appStore/store";
import { detached, writer } from "@/lib/appStore/ui";
import { reserveCheckoutTab } from "@/lib/checkout-tab";
import { currentTranslations, I18n, type Translations } from "@/lib/i18n";
import { failedRead, LoadFailed } from "../feedback/LoadFailed";
import { badgeVariants } from "../ui/badge";
import { buttonVariants } from "../ui/buttonVariants";
import { Icon } from "../ui/Icon";
import { spinner } from "../ui/parts";
import { toast } from "../ui/toast";
import { Account, Billing } from "./account";
import {
  BackFromCheckout,
  checkoutReturn,
  leaveUnsoldPlan,
  WelcomeToPro,
} from "./checkoutReturn";
import { customerPortalButton } from "./customerPortalButton";
import { planOption, usageMeter } from "./PlanOption";
import { dataRow, settingsPage } from "./settingsView";
import "@/lib/settingsEnglish";

const PLANS = getPolarPlanIds(
  process.env.NODE_ENV === "production" ? "production" : "development"
);

const PRO_FEATURE_KEYS = [
  "unlimitedCards",
  "unlimitedStorage",
  "summaryAndTags",
  "audioTranscription",
  "browserExtensions",
  "apps",
  "apiAndMcp",
] as const;

const Message = UiSchema.TaggedEnum({
  ClickedCheckout: {},
  ClickedPortal: {},
  Finished: {},
  OpenedCheckout: {},
  PickedPlan: { planId: Schema.String },
});
type H = Html.H<typeof Message.Type>;

// Called as the Command starts, so still inside the click: browsers block a
// tab opened any later.
const reserveTab = () =>
  reserveCheckoutTab({
    assign: (url) => {
      window.location.assign(url);
    },
    openWindow: (url, target) => window.open(url, target),
  });

class OpenCheckout extends Command.Service<OpenCheckout>()(
  "settings/OpenCheckout",
  { args: { planId: Schema.String }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const words = yield* currentTranslations;
      const create = yield* writer(
        v1Mutation("createCheckout", { invalidates: "none" })
      );
      return ({ planId }) =>
        Effect.suspend(() => {
          const tab = reserveTab();
          captureEvent("checkout_started");
          const t = words().t("app.settings");
          const id = toast.loading(t("openingCheckout"), {
            id: TOAST_IDS.checkoutOpen,
          });
          return tab
            .navigate(
              Effect.map(
                create({ body: { productId: planId } }),
                ({ url }) => url
              )
            )
            .pipe(
              // Leaving the page mustn't leave the new tab blank.
              detached,
              Effect.match({
                onFailure: (error) => {
                  captureClientException(error, {
                    operation: "billing.create_checkout_link",
                  });
                  toast.error(t("checkoutFailed"), { id });
                  return Message.Finished();
                },
                onSuccess: (openedIn) => {
                  captureEvent("checkout_opened");
                  if (openedIn === "new-tab") {
                    toast.success(t("checkoutNewTab"), { id });
                  } else {
                    toast.dismiss(id);
                  }
                  return Message.OpenedCheckout();
                },
              })
            );
        });
    })
  );
}

// Polar's portal, in a new tab as checkout is.
class OpenPortal extends Command.Service<OpenPortal>()("settings/OpenPortal", {
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const words = yield* currentTranslations;
      const create = yield* writer(
        v1Mutation("createBillingPortal", { invalidates: "none" })
      );
      return () =>
        Effect.suspend(() => {
          const tab = reserveTab();
          const t = words().t("hooks.settings");
          const id = toast.loading(t("openingPortal"), {
            id: TOAST_IDS.customerPortal,
          });
          return tab.navigate(Effect.map(create({}), ({ url }) => url)).pipe(
            detached,
            Effect.match({
              onFailure: (error) => {
                captureClientException(error, {
                  operation: "billing.customer_portal",
                });
                toast.error(t("portalFailed"), { id });
              },
              onSuccess: (openedIn) => {
                if (openedIn === "new-tab") {
                  toast.success(t("portalOpened"), { id });
                } else {
                  toast.dismiss(id);
                }
              },
            }),
            Effect.as(Message.Finished())
          );
        });
    })
  );
}

interface Data {
  readonly badge: string;
  readonly billingTitle: string;
  readonly count: number;
  readonly current: string;
  readonly ends: string | null;
  readonly eyebrow: string;
  readonly heroTitle: string;
  readonly limitReached: string;
  readonly loading: boolean;
  readonly loadingLabel: string;
  readonly opening: boolean;
  readonly portal: string;
  readonly pro: boolean;
  readonly remaining: string;
  readonly thanks: string;
  readonly usage: string;
  readonly usageLabel: string;
}
const GROUP = "bg-card divide-y overflow-hidden rounded-xl border";
function hero(h: H, p: Data) {
  return h.div
    .class(
      "fade-in animate-in bg-card flex items-center gap-4 rounded-xl border px-5 py-5 duration-300"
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
            .class("bg-muted mx-0 block w-24 animate-pulse rounded-full", size)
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
        "fade-in animate-in duration-300"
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
          dataRow(h, {
            label: p.current,
            labelId: "current-plan-title",
            description: p.ends,
            action: badge,
          }),
          dataRow(h, {
            label: p.usageLabel,
            description:
              free &&
              h.span.class(full && "text-destructive").children(p.remaining),
            action: usage(h, p),
          }),
          free &&
            full &&
            h.p
              .attr("role", "status")
              .class("text-destructive px-4 py-2.5 text-[13px] leading-5")
              .children(p.limitReached),
          p.pro &&
            dataRow(h, {
              label: p.billingTitle,
              action: customerPortalButton(
                h,
                p.portal,
                p.opening,
                p.loadingLabel,
                Message.ClickedPortal()
              ),
            })
        )
    );
}

function proFeatureList<M>(
  h: Html.H<M>,
  t: TeakTranslator<"settings.subscription">
) {
  return h.ul
    .class("grid grid-cols-1 gap-x-6 gap-y-2.5 px-4 py-4 sm:grid-cols-2")
    .children(
      PRO_FEATURE_KEYS.map((feature) =>
        h.li
          .class("text-muted-foreground flex items-center gap-2 text-sm")
          .children(
            Icon(h, Check, {
              class: "text-primary size-3.5 shrink-0",
              strokeWidth: 2.5,
            }),
            h.span.children(t(`features.${feature}`))
          )
      )
    );
}

function caption<M>(h: Html.H<M>, id: string, title: string) {
  return h.div
    .class("flex min-h-7 flex-wrap items-center justify-between gap-x-3 px-1")
    .children(
      h.h3
        .attr("id", id)
        .class("text-muted-foreground text-[13px] leading-5 font-medium")
        .children(title)
    );
}

const plansFrom = ({ intl, t: translations }: Translations) => {
  const t = translations("settings.subscription");
  const price = (cents: number) =>
    cents ? `$${(cents / 100).toLocaleString(intl)}` : "--";
  return [
    {
      planId: PLANS.yearly,
      title: t("yearly"),
      price: price(PRO_YEARLY_PRICE_CENTS),
      intervalLabel: t("perYear"),
      badge: t("bestValue", { percent: yearlySavingsPercent() }),
    },
    {
      planId: PLANS.monthly,
      title: t("monthly"),
      price: price(PRO_MONTHLY_PRICE_CENTS),
      intervalLabel: t("perMonth"),
    },
  ];
};

function upgrade(
  h: H,
  { busy, selected }: { busy: boolean; selected: string },
  i18n: Translations
) {
  const t = i18n.t("settings.subscription");
  return h.section
    .attrs({
      "aria-labelledby": "upgrade-title",
      "data-slot": "settings-section",
      id: "upgrade",
    })
    .class("scroll-mt-20 space-y-2")
    .children(
      caption(h, "upgrade-title", t("title")),
      h.fieldset.class("grid grid-cols-1 gap-3 sm:grid-cols-2").children(
        h.legend.class("sr-only").children(t("choosePlan")),
        plansFrom(i18n).map((plan) =>
          planOption(
            h,
            plan,
            plan.planId === selected,
            busy,
            Message.PickedPlan({ planId: plan.planId })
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
              .children(t("everythingInPro")),
            proFeatureList(h, t)
          ),
          h.div
            .class(
              "flex flex-wrap items-center justify-between gap-3 px-4 py-3"
            )
            .children(
              h.span
                .class("text-muted-foreground text-[13px]")
                .children(t("cancelAnytime")),
              h.button
                .attrs({ type: "button", "data-slot": "button" })
                .disabled(busy)
                .on("click", Message.ClickedCheckout())
                .class(buttonVariants())
                .children(
                  busy
                    ? spinner(h, i18n.t("ui")("loading"))
                    : t("continueToCheckout")
                )
            )
        )
    );
}

const dataFrom = (
  {
    count,
    endsAt,
    opening,
    pro,
  }: {
    /** Undefined while the account loads. */
    count: number | undefined;
    endsAt: string | null | undefined;
    opening: boolean;
    pro: boolean;
  },
  { intl, t: translations }: Translations
): Data => {
  const t = translations("settings.plan");
  const content = translations("settings.content");
  const cards = count ?? 0;
  const ending = pro && endsAt ? new Date(endsAt) : null;
  return {
    badge: content(pro ? "pro" : "freePlan"),
    billingTitle: t("billingTitle"),
    count: cards,
    current: t("currentTitle"),
    ends:
      ending &&
      t("endsOn", {
        date: ending.toLocaleDateString(intl, { dateStyle: "long" }),
      }),
    eyebrow: t("proEyebrow"),
    heroTitle: t("proTitle"),
    limitReached: t("limitReached"),
    loading: count === undefined,
    loadingLabel: translations("ui")("loading"),
    opening,
    portal: ending ? t("keepPro") : content("manageSubscription"),
    pro,
    remaining:
      cards >= FREE_TIER_LIMIT
        ? t("limitReachedShort")
        : t("remaining", { count: FREE_TIER_LIMIT - cards }),
    thanks: t("proThanks"),
    usage: pro
      ? t("unlimited", { count: cards })
      : t("usage", {
          count: cards.toLocaleString(intl),
          limit: FREE_TIER_LIMIT.toLocaleString(intl),
        }),
    usageLabel: t("usageLabel"),
  };
};

/** The plan, its usage, and checkout or the billing portal. */
export const PlanSettings = Html.component({
  name: "PlanSettings",
  model: Schema.Struct({
    /** What is opening in a new tab. */
    opening: Schema.NullOr(Schema.Literals(["checkout", "portal"])),
    selected: Schema.String,
  }),
  message: Message,
  reads: {
    account: Account,
    billing: Billing,
    i18n: I18n,
    returned: BackFromCheckout,
  },
})
  .make({
    init: () => ({ opening: null, selected: PLANS.yearly }),
    update: {
      ClickedCheckout: ($) =>
        $.model.opening
          ? $.model
          : $.evolve({ opening: "checkout" }).run(
              OpenCheckout.make({ planId: $.model.selected })
            ),
      ClickedPortal: ($) =>
        $.model.opening
          ? $.model
          : $.evolve({ opening: "portal" }).run(OpenPortal.make()),
      Finished: ($) => $.evolve({ opening: null }),
      // This tab stays open while they pay in the other.
      OpenedCheckout: ($) =>
        $.evolve({ opening: null }).run(WelcomeToPro.make()),
      PickedPlan: ($, { planId }) => $.evolve({ selected: planId }),
    },
    view: (h, { opening, selected }) => {
      const { account, billing, i18n, returned } = h.reads;
      const failed = failedRead(account);
      if (failed) {
        return LoadFailed(h, {
          props: { boundary: "settings", error: Cause.squash(failed.cause) },
        });
      }
      const sold = dataOf(billing);
      if (sold?.enabled === false) {
        return h.div;
      }
      const user = dataOf(account);
      const pro = user?.plan === "pro";
      const free = user !== undefined && !pro;
      const data = dataFrom(
        {
          count: user === undefined ? undefined : (user?.cardCount ?? 0),
          endsAt: sold?.subscription?.endsAt,
          opening: opening === "portal",
          pro,
        },
        i18n
      );
      const t = i18n.t("settings.plan");
      return settingsPage(
        h,
        i18n.t("settings.pages")("plan.title"),
        pro && hero(h, data),
        currentPlan(h, data),
        pro &&
          h.section
            .attrs({
              "aria-labelledby": "pro-features-title",
              id: "pro-features",
            })
            .class("space-y-2")
            .children(
              caption(h, "pro-features-title", t("includedTitle")),
              h.div
                .attr("data-slot", "settings-group")
                .class(GROUP)
                .children(proFeatureList(h, i18n.t("settings.subscription")))
            ),
        free &&
          (returned
            ? h.p
                .attr("role", "status")
                .class(
                  "bg-card text-muted-foreground rounded-xl border px-5 py-4 text-[13px] leading-5"
                )
                .children(t("finishingUpgrade"))
            : upgrade(h, { busy: opening === "checkout", selected }, i18n))
      );
    },
    subscriptions: () => [checkoutReturn, leaveUnsoldPlan],
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(OpenCheckout.layer, OpenPortal.layer, WelcomeToPro.layer)
    )
  );
