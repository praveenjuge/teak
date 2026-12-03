import type { Doc } from "@teak/convex/_generated/dataModel";
import { FREE_TIER_LIMIT } from "@teak/convex/shared/constants";
import { isLocalDevelopmentHostname } from "@teak/convex/shared/localHosts";
import { isApprovedActiveSubscription } from "@teak/convex/shared/polarPlans";
import { workosDisplayName } from "@teak/convex/shared/workosIds";
import { DEFAULT_LOCALE, isSupportedLocale } from "@teak/i18n/locales";
import { and, asc, eq, isNull } from "drizzle-orm";
import {
  billingCustomers,
  billingProducts,
  billingSubscriptions,
  users,
} from "../../global/schema";
import {
  cards,
  userCardUsage,
  userCardUsageShards,
  userPreferences,
} from "../../vault/schema";
import type { ReadContext, ReadEnv } from "../context";
import { documentsFrom } from "../documents";

// Who the caller is and what their plan allows: `securitySessions.ts`'s
// session profile, `card/quota.ts`'s card allowance, `billing/polar.ts`'s
// premium check and the account's locale.

type UserDoc = Doc<"users">;
type UsageDoc = Doc<"userCardUsage">;
type UsageShardDoc = Doc<"userCardUsageShards">;
/** The fields of a Polar subscription the premium check reads. */
interface SubscriptionDoc {
  productId: string;
  status: string;
  trialEnd?: string | null;
}

/**
 * Deployment values Convex reads that `ReadEnv` doesn't name yet. The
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
 * `readHasPremium`: an active subscription to an approved plan. Polar's
 * `getCurrentSubscription` throws when a lookup finds two rows or a
 * subscription's product is missing, and Convex then applies free limits;
 * teak-api does the same, so until the billing port fills
 * `billing_products`, a subscription reads as free here.
 */
const readHasPremium = async (
  ctx: Pick<ReadContext, "global" | "now">,
  userId: string
): Promise<boolean> => {
  const customers = await ctx.global
    .select({ id: billingCustomers.id })
    .from(billingCustomers)
    .where(eq(billingCustomers.userId, userId))
    .limit(2);
  const [customer] = customers;
  if (customers.length !== 1 || !customer) {
    return false;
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
    return false;
  }
  if (
    subscription.status === "trialing" &&
    subscription.trialEnd &&
    subscription.trialEnd <= new Date(ctx.now).toISOString()
  ) {
    return false;
  }
  const [product] = await ctx.global
    .select({ id: billingProducts.id })
    .from(billingProducts)
    .where(eq(billingProducts.id, subscription.productId))
    .limit(1);
  if (!product) {
    return false;
  }
  return isApprovedActiveSubscription(subscription);
};

/** `readCardEntitlement`: Pro, or everyone while billing is off. */
export const readCardEntitlement = async (
  ctx: Pick<ReadContext, "env" | "global" | "now">,
  userId: string
): Promise<boolean> =>
  billingDisabled(ctx) || (await readHasPremium(ctx, userId));

/** `CARD_USAGE_SHARD_VERSION`, and its shards (16 base, 8 overflow). */
const CARD_USAGE_SHARD_VERSION = 1;
const CARD_USAGE_TOTAL_SHARDS = 24;
const CARD_USAGE_SCAN_LIMIT = FREE_TIER_LIMIT + 1;

interface UsageSnapshot {
  activeCardCount: number;
  isCountExact?: boolean;
  isSaturated: boolean;
  shardVersion?: number;
}

/** `getCardUsageSnapshot`: the usage row, its shards summed once sharded. */
const cardUsageSnapshot = (
  ctx: Pick<ReadContext, "vault">
): UsageSnapshot | null => {
  const rows = documentsFrom<UsageDoc>(
    userCardUsage,
    ctx.vault.select().from(userCardUsage).limit(2).values()
  );
  if (rows.length > 1) {
    throw new Error("unique() query returned more than one result");
  }
  const [usage] = rows;
  if (usage?.shardVersion !== CARD_USAGE_SHARD_VERSION) {
    return usage ?? null;
  }
  const shards = documentsFrom<UsageShardDoc>(
    userCardUsageShards,
    ctx.vault
      .select()
      .from(userCardUsageShards)
      .orderBy(
        asc(userCardUsageShards.shard),
        asc(userCardUsageShards.creationTime),
        asc(userCardUsageShards.id)
      )
      .values()
  );
  let activeCardCount = 0;
  for (let shard = 0; shard < CARD_USAGE_TOTAL_SHARDS; shard += 1) {
    const matching = shards.filter((row) => row.shard === shard);
    if (matching.length > 1) {
      throw new Error("unique() query returned more than one result");
    }
    const [row] = matching;
    if (!row) {
      throw new Error(`Card usage shard ${shard} is missing for user`);
    }
    activeCardCount += row.activeCardCount;
  }
  return {
    activeCardCount,
    isCountExact: usage.isCountExact ?? true,
    isSaturated: activeCardCount >= FREE_TIER_LIMIT,
    shardVersion: usage.shardVersion,
  };
};

/** `activeCardCountOf`. */
const activeCardCountOf = (
  ctx: Pick<ReadContext, "vault">,
  usage: UsageSnapshot | null
): number => {
  if (usage?.isCountExact) {
    return usage.activeCardCount;
  }
  if (
    usage?.isCountExact === false &&
    usage.activeCardCount >= CARD_USAGE_SCAN_LIMIT
  ) {
    return CARD_USAGE_SCAN_LIMIT;
  }
  return ctx.vault
    .select({ id: cards.id })
    .from(cards)
    .where(isNull(cards.isDeleted))
    .limit(CARD_USAGE_SCAN_LIMIT)
    .all().length;
};

/** `readFreeCardAllowance`. */
export const readFreeCardAllowance = (ctx: Pick<ReadContext, "vault">) => {
  const usage = cardUsageSnapshot(ctx);
  const cardCount = activeCardCountOf(ctx, usage);
  const countRefuses =
    usage !== null &&
    usage.shardVersion !== CARD_USAGE_SHARD_VERSION &&
    (usage.isSaturated || usage.isCountExact !== true);
  return {
    cardCount,
    canCreateCard: !countRefuses && cardCount < FREE_TIER_LIMIT,
  };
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

const APP_PROD_URL = "https://app.teakvault.com";
const DEFAULT_TEAK_DEV_APP_URL = "http://localhost:3000";

const isTeakHost = (hostname: string) =>
  hostname === "teakvault.com" || hostname.endsWith(".teakvault.com");

/** `resolveTeakDevAppUrl`: the configured dev app's origin, no trailing slash. */
const devAppUrl = (configured: string | undefined) => {
  const url = new URL(configured?.trim() || DEFAULT_TEAK_DEV_APP_URL);
  url.pathname = "";
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/$/, "");
};

/** `readSelfHostedAppUrl`. */
const selfHostedAppUrl = (raw: string | undefined): string | undefined => {
  const value = raw?.trim();
  if (!value) {
    return;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return;
  }
  if (
    !(url.protocol === "https:" || url.protocol === "http:") ||
    isTeakHost(url.hostname)
  ) {
    return;
  }
  return url.origin;
};

/** `getAppBaseUrl`: the web app links in answers point at. */
export const appBaseUrl = (
  ctx: Pick<ReadContext, "env">,
  requestUrl: string
): string => {
  const env = accountEnv(ctx);
  const { hostname } = new URL(requestUrl);
  if (
    isLocalDevelopmentHostname(hostname) ||
    env.TEAK_DEV_DEPLOYMENT === "true"
  ) {
    return devAppUrl(env.TEAK_DEV_APP_URL);
  }
  return selfHostedAppUrl(env.SITE_URL) ?? APP_PROD_URL;
};
