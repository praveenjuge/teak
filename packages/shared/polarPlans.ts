import { SETTINGS_PATHS } from "./webRoutes";

export const POLAR_PLAN_IDS = {
  development: {
    monthly: "a02153cd-c49d-49ae-8be6-464296a39a23",
    yearly: "f3073c34-8b4d-40b7-8123-2f8cbacbc609",
  },
  production: {
    monthly: "d46c71a7-61dc-4dc8-b53d-9a73d0204c28",
    yearly: "6fb24b68-09e0-42c4-b090-f0e03cb7de56",
  },
} as const;

export type PolarPlanEnvironment = keyof typeof POLAR_PLAN_IDS;

export const getPolarPlanIds = (environment: PolarPlanEnvironment) =>
  POLAR_PLAN_IDS[environment];

export const APPROVED_POLAR_PRODUCT_IDS = new Set<string>([
  POLAR_PLAN_IDS.development.monthly,
  POLAR_PLAN_IDS.development.yearly,
  POLAR_PLAN_IDS.production.monthly,
  POLAR_PLAN_IDS.production.yearly,
]);

export const isApprovedPolarProductId = (
  productId: unknown
): productId is string =>
  typeof productId === "string" && APPROVED_POLAR_PRODUCT_IDS.has(productId);

interface PolarSubscriptionLike {
  product?: { id?: unknown } | null;
  productId?: unknown;
  status?: unknown;
}

export const subscriptionProductId = (
  subscription: PolarSubscriptionLike | null | undefined
): string | null => {
  if (typeof subscription?.productId === "string") {
    return subscription.productId;
  }
  if (typeof subscription?.product?.id === "string") {
    return subscription.product.id;
  }
  return null;
};

export const isApprovedActiveSubscription = (
  subscription: PolarSubscriptionLike | null | undefined
): boolean =>
  subscription?.status === "active" &&
  isApprovedPolarProductId(subscriptionProductId(subscription));

interface PolarSubscriptionDates extends PolarSubscriptionLike {
  cancelAtPeriodEnd?: unknown;
  currentPeriodEnd?: unknown;
  endsAt?: unknown;
}

/** What Settings › Plan shows about a Pro subscription. */
export interface SubscriptionStatus {
  /** When a cancelled subscription stops (ISO 8601); null while it renews. */
  endsAt: string | null;
}

/**
 * `billing:getSubscriptionStatus`: when the account's Pro plan ends, if it
 * was cancelled; null without an active Pro subscription. Both backends
 * answer it from their copy of Polar's subscription.
 */
export const subscriptionStatusOf = (
  subscription: PolarSubscriptionDates | null | undefined
): SubscriptionStatus | null => {
  if (!(subscription && isApprovedActiveSubscription(subscription))) {
    return null;
  }
  const endsAt =
    typeof subscription.endsAt === "string" ? subscription.endsAt : null;
  const periodEnd =
    typeof subscription.currentPeriodEnd === "string"
      ? subscription.currentPeriodEnd
      : null;
  return {
    endsAt:
      subscription.cancelAtPeriodEnd === true ? (endsAt ?? periodEnd) : endsAt,
  };
};

/** The query param Settings › Plan opens with after a finished checkout. */
export const CHECKOUT_DONE_PARAM = "checkout";

/**
 * Where Polar sends people back to Teak's web app at `appBase`: Settings ›
 * Plan, flagged after a finished checkout so it can welcome them to Pro.
 */
export const billingReturnUrls = (appBase: string) => {
  const plan = new URL(SETTINGS_PATHS.plan, appBase);
  const done = new URL(plan);
  done.searchParams.set(CHECKOUT_DONE_PARAM, "success");
  return { returnUrl: plan.toString(), successUrl: done.toString() };
};
