import "./settings.css";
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
const GROUP = "settings-group";
function hero(h: H, p: Data) {
  return h.div.class("appear pro-hero").children(
    h.span
      .attr("aria-hidden", "true")
      .class("pro-hero-icon")
      .children(Icon(h, Sparkles, { class: "icon-lg", strokeWidth: 1.6 })),
    h.div
      .class("can-shrink")
      .children(
        h.p.class("pro-hero-eyebrow").children(p.eyebrow),
        h.p.class("pro-hero-title").children(p.heroTitle),
        h.p.class("pro-hero-text").children(p.thanks)
      )
  );
}

function usage(h: H, p: Data) {
  if (p.loading) {
    return h.span
      .attr("aria-hidden", "true")
      .class("row-wide")
      .children(
        ["plan-usage-meter", "skeleton-text"].map((size) =>
          h.span
            .attr("data-slot", "setting-value-skeleton")
            .class("plan-usage-value", size)
        )
      );
  }
  return p.pro ? h.span.class("note").children(p.usage) : usageMeter(h, p);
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
        "appear settings-appear"
      )
      .children(p.badge);
  return h.section
    .attrs({ "aria-labelledby": "current-plan-title", id: "current-plan" })
    .class("settings-section")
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
              free && h.span.class(full && "danger").children(p.remaining),
            action: usage(h, p),
          }),
          free &&
            full &&
            h.p
              .attr("role", "status")
              .class("plan-error")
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
  return h.ul.class("pro-features").children(
    PRO_FEATURE_KEYS.map((feature) =>
      h.li.class("pro-feature").children(
        Icon(h, Check, {
          class: "pro-feature-icon",
          strokeWidth: 2.5,
        }),
        h.span.children(t(`features.${feature}`))
      )
    )
  );
}

function caption<M>(h: Html.H<M>, id: string, title: string) {
  return h.div
    .class("plan-caption")
    .children(h.h3.attr("id", id).class("plan-caption-title").children(title));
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
    .class("plan-upgrade")
    .children(
      caption(h, "upgrade-title", t("title")),
      h.fieldset.class("plan-options").children(
        h.legend.class("visually-hidden").children(t("choosePlan")),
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
        .class("plan-features")
        .children(
          h.div.children(
            h.p.class("plan-features-title").children(t("everythingInPro")),
            proFeatureList(h, t)
          ),
          h.div.class("plan-checkout").children(
            h.span.class("plan-checkout-note").children(t("cancelAnytime")),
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
            .class("stack")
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
                .class("plan-notice")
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
