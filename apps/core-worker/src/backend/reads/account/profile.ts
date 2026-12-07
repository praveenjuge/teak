import { DEFAULT_LOCALE, isSupportedLocale } from "@teak/i18n/locales";
import { FREE_TIER_LIMIT } from "@teak/shared/constants";
import type { Doc } from "@teak/shared/model";
import { isApprovedActiveSubscription } from "@teak/shared/polarPlans";
import { workosDisplayName } from "@teak/shared/workosIds";
import { and, count, eq, isNull } from "drizzle-orm";
import {
  billingCustomers,
  billingProducts,
  billingSubscriptions,
  users,
} from "../../global/schema";
import { cards, userCardUsage, userPreferences } from "../../vault/schema";
import { appBaseUrl as appBaseUrlFor } from "../appUrl";
import type { ReadContext, ReadEnv } from "../context";
import { documentsFrom } from "../documents";

// Who the caller is and what their plan allows: `securitySessions.ts`'s
// session profile, `card/quota.ts`'s card allowance, `billing/polar.ts`'s
// premium check and the account's locale.

type UserDoc = Doc<"users">;
/** The fields of a Polar subscription the premium check reads. */
export interface SubscriptionDoc {
  cancelAtPeriodEnd?: boolean;
  currentPeriodEnd?: string | null;
  customerId: string;
  endsAt?: string | null;
  productId: string;
  status: string;
  trialEnd?: string | null;
}

/**
 * Deployment values account reads use that `ReadEnv` doesn't name yet. The
 * vault hands reads the Worker's whole env, so each is read when bound.
 */
export const accountEnv = (ctx: Pick<ReadContext, "env">): ReadEnv => ctx.env;

const isOn = (value: string | undefined) =>
  value?.trim().toLowerCase() === "true";

/** `readBillingDisabled`. */
export const billingDisabled = (ctx: Pick<ReadContext, "env">) =>
  isOn(accountEnv(ctx).BILLING_DISABLED);

/** The owner row for a Teak user ID (`by_teakUserId`, unique). */
export const readOwnerRow = async (
  ctx: Pick<ReadContext, "global">,
  teakUserId: string
): Promise<UserDoc | null> => {
  const rows = documentsFrom<UserDoc>(
    users,
    await ctx.global
      .select()
      .from(users)
      .where(eq(users.teakUserId, teakUserId))
      .limit(2)
      .values()
  );
  if (rows.length > 1) {
    throw new Error("unique() query returned more than one result");
  }
  return rows[0] ?? null;
};

export interface SessionProfileUser {
  _id: string;
  email: string;
  emailVerified: true;
  image: null;
  name: string | null;
}

/**
 * `getSessionProfile`: the signed-in user, from the token's claims, or the
 * owner row for an older token without the address.
 */
export const sessionProfile = async (
  ctx: Pick<ReadContext, "global" | "session" | "teakUserId">
): Promise<SessionProfileUser | null> => {
  const { session, teakUserId } = ctx;
  if (!(session && teakUserId)) {
    return null;
  }
  const { claims } = session;
  const claimEmail = typeof claims.email === "string" ? claims.email : null;
  const row = claimEmail ? null : await readOwnerRow(ctx, teakUserId);
  const email = claimEmail ?? row?.email;
  if (!email) {
    return null;
  }
  return {
    _id: teakUserId,
    email,
    emailVerified: true,
    name: claimEmail
      ? workosDisplayName(claims.name, claims.first_name, claims.last_name)
      : (row?.name ?? null),
    image: null,
  };
};

/**
 * Polar's `getCurrentSubscription`: the customer's one subscription that
 * hasn't ended, or null. Polar throws where a lookup finds two rows or the
 * subscription's product is missing; this answers null there, which every
 * caller treats as none. Products come from the account copy and Polar's
 * product webhooks (src/billing/polar.ts).
 */
export const readCurrentSubscription = async (
  ctx: Pick<ReadContext, "global" | "now">,
  userId: string
): Promise<SubscriptionDoc | null> => {
  const customers = await ctx.global
    .select({ id: billingCustomers.id })
    .from(billingCustomers)
    .where(eq(billingCustomers.userId, userId))
    .limit(2);
  const [customer] = customers;
  if (customers.length !== 1 || !customer) {
    return null;
  }
  const subscriptions = documentsFrom<SubscriptionDoc>(
    billingSubscriptions,
    await ctx.global
      .select()
      .from(billingSubscriptions)
      .where(
        and(
          eq(billingSubscriptions.customerId, customer.id),
          isNull(billingSubscriptions.endedAt)
        )
      )
      .limit(2)
      .values()
  );
  const [subscription] = subscriptions;
  if (subscriptions.length !== 1 || !subscription) {
    return null;
  }
  if (
    subscription.status === "trialing" &&
    subscription.trialEnd &&
    subscription.trialEnd <= new Date(ctx.now).toISOString()
  ) {
    return null;
  }
  const [product] = await ctx.global
    .select({ id: billingProducts.id })
    .from(billingProducts)
    .where(eq(billingProducts.id, subscription.productId))
    .limit(1);
  return product ? subscription : null;
};

/** `readHasPremium`: an active subscription to an approved plan. */
const readHasPremium = async (
  ctx: Pick<ReadContext, "global" | "now">,
  userId: string
): Promise<boolean> =>
  isApprovedActiveSubscription(await readCurrentSubscription(ctx, userId));

/** `readCardEntitlement`: Pro, or everyone while billing is off. */
export const readCardEntitlement = async (
  ctx: Pick<ReadContext, "env" | "global" | "now">,
  userId: string
): Promise<boolean> =>
  billingDisabled(ctx) || (await readHasPremium(ctx, userId));

/**
 * The free plan's card allowance: how many cards are out of Trash (the
 * usage row, or the cards counted while it has none) and whether one more
 * fits.
 */
export const readFreeCardAllowance = (ctx: Pick<ReadContext, "vault">) => {
  const stored = ctx.vault
    .select({ activeCardCount: userCardUsage.activeCardCount })
    .from(userCardUsage)
    .get()?.activeCardCount;
  const cardCount =
    stored ??
    ctx.vault
      .select({ n: count() })
      .from(cards)
      .where(isNull(cards.isDeleted))
      .get()?.n ??
    0;
  return { cardCount, canCreateCard: cardCount < FREE_TIER_LIMIT };
};

/** `readCardAllowance`: what the user's plan allows. */
export const readCardAllowance = async (
  ctx: Pick<ReadContext, "env" | "global" | "now" | "vault">,
  userId: string
) => {
  const hasPremium = await readCardEntitlement(ctx, userId);
  const { canCreateCard, cardCount } = readFreeCardAllowance(ctx);
  return {
    hasPremium,
    cardCount,
    cardLimit: hasPremium ? null : FREE_TIER_LIMIT,
    canCreateCard: hasPremium || canCreateCard,
  };
};

/** `readAccountLocale`: the chosen language, or English. */
export const readAccountLocale = (ctx: Pick<ReadContext, "vault">): string => {
  const rows = ctx.vault
    .select({ locale: userPreferences.locale })
    .from(userPreferences)
    .limit(2)
    .all();
  if (rows.length > 1) {
    throw new Error("unique() query returned more than one result");
  }
  const stored = rows[0]?.locale;
  return isSupportedLocale(stored) ? stored : DEFAULT_LOCALE;
};

/** `getAppBaseUrl`: the web app links in answers point at. */
export const appBaseUrl = (
  ctx: Pick<ReadContext, "env">,
  requestUrl: string
): string => appBaseUrlFor(ctx.env, requestUrl);
