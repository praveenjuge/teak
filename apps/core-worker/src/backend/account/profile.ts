import { FREE_TIER_LIMIT } from "@teak/shared/constants";
import type { Doc } from "@teak/shared/model";
import { isApprovedActiveSubscription } from "@teak/shared/polarPlans";
import { workosDisplayName } from "@teak/shared/workosIds";
import { and, count, eq, isNull } from "drizzle-orm";
import { Effect } from "effect";
import { readSetting, settings } from "../../services/config";
import {
  type GlobalDatabaseFailed,
  onGlobal,
} from "../../services/globalDatabase";
import { runRejectingAsThrown } from "../background/causeMessage";
import {
  billingCustomers,
  billingProducts,
  billingSubscriptions,
  users,
} from "../global/schema";
import { appBaseUrl as appBaseUrlFor } from "../reads/appUrl";
import type { ReadContext, ReadEnv } from "../reads/context";
import { documentsFrom } from "../reads/documents";
import { readLocale } from "../vault/locale";
import { cards } from "../vault/schema";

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

/** `readBillingDisabled`. */
export const billingDisabled = (ctx: Pick<ReadContext, "env">) =>
  readSetting(accountEnv(ctx), settings.billingDisabled);

/** The owner row for a Teak user ID (`by_teakUserId`, unique). */
export const ownerRow = Effect.fn("profile.ownerRow")(function* (
  ctx: Pick<ReadContext, "global">,
  teakUserId: string
) {
  const rows = documentsFrom<UserDoc>(
    users,
    yield* onGlobal(ctx.global, (db) =>
      db
        .select()
        .from(users)
        .where(eq(users.teakUserId, teakUserId))
        .limit(2)
        .values()
    )
  );
  if (rows.length > 1) {
    return yield* Effect.die(
      new Error("unique() query returned more than one result")
    );
  }
  return rows[0] ?? null;
});

/** `ownerRow` as a Promise. */
export const readOwnerRow = (
  ctx: Pick<ReadContext, "global">,
  teakUserId: string
): Promise<UserDoc | null> => runRejectingAsThrown(ownerRow(ctx, teakUserId));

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
export const profileOf = Effect.fn("profile.session")(function* (
  ctx: Pick<ReadContext, "global" | "session" | "teakUserId">
) {
  const { session, teakUserId } = ctx;
  if (!(session && teakUserId)) {
    return null;
  }
  const { claims } = session;
  const claimEmail = typeof claims.email === "string" ? claims.email : null;
  const row = claimEmail ? null : yield* ownerRow(ctx, teakUserId);
  const email = claimEmail ?? row?.email;
  if (!email) {
    return null;
  }
  const profile: SessionProfileUser = {
    _id: teakUserId,
    email,
    emailVerified: true,
    name: claimEmail
      ? workosDisplayName(claims.name, claims.first_name, claims.last_name)
      : (row?.name ?? null),
    image: null,
  };
  return profile;
});

/** `profileOf` as a Promise. */
export const sessionProfile = (
  ctx: Pick<ReadContext, "global" | "session" | "teakUserId">
): Promise<SessionProfileUser | null> => runRejectingAsThrown(profileOf(ctx));

/**
 * Polar's `getCurrentSubscription`: the customer's one subscription that
 * hasn't ended, or null. Polar throws where a lookup finds two rows or the
 * subscription's product is missing; this answers null there, which every
 * caller treats as none. Products come from the account copy and Polar's
 * product webhooks (src/billing/polar.ts).
 */
export const currentSubscription = Effect.fn("profile.currentSubscription")(
  function* (ctx: Pick<ReadContext, "global" | "now">, userId: string) {
    const customers = yield* onGlobal(ctx.global, (db) =>
      db
        .select({ id: billingCustomers.id })
        .from(billingCustomers)
        .where(eq(billingCustomers.userId, userId))
        .limit(2)
    );
    const [customer] = customers;
    if (customers.length !== 1 || !customer) {
      return null;
    }
    const subscriptions = documentsFrom<SubscriptionDoc>(
      billingSubscriptions,
      yield* onGlobal(ctx.global, (db) =>
        db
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
      )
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
    const [product] = yield* onGlobal(ctx.global, (db) =>
      db
        .select({ id: billingProducts.id })
        .from(billingProducts)
        .where(eq(billingProducts.id, subscription.productId))
        .limit(1)
    );
    return product ? subscription : null;
  }
);

/** `currentSubscription` as a Promise. */
export const readCurrentSubscription = (
  ctx: Pick<ReadContext, "global" | "now">,
  userId: string
): Promise<SubscriptionDoc | null> =>
  runRejectingAsThrown(currentSubscription(ctx, userId));

/** `readCardEntitlement`: Pro, or everyone while billing is off. */
export const cardEntitlement = (
  ctx: Pick<ReadContext, "env" | "global" | "now">,
  userId: string
): Effect.Effect<boolean, GlobalDatabaseFailed> =>
  billingDisabled(ctx)
    ? Effect.succeed(true)
    : Effect.map(
        currentSubscription(ctx, userId),
        isApprovedActiveSubscription
      );

/** `cardEntitlement` as a Promise. */
export const readCardEntitlement = (
  ctx: Pick<ReadContext, "env" | "global" | "now">,
  userId: string
): Promise<boolean> => runRejectingAsThrown(cardEntitlement(ctx, userId));

/**
 * The free plan's card allowance: how many cards are out of Trash and
 * whether one more fits.
 */
export const readFreeCardAllowance = (ctx: Pick<ReadContext, "vault">) => {
  const cardCount =
    ctx.vault
      .select({ n: count() })
      .from(cards)
      .where(isNull(cards.isDeleted))
      .get()?.n ?? 0;
  return { cardCount, canCreateCard: cardCount < FREE_TIER_LIMIT };
};

/** `readCardAllowance`: what the user's plan allows. */
export const cardAllowance = Effect.fn("profile.cardAllowance")(function* (
  ctx: Pick<ReadContext, "env" | "global" | "now" | "vault">,
  userId: string
) {
  const hasPremium = yield* cardEntitlement(ctx, userId);
  const { canCreateCard, cardCount } = readFreeCardAllowance(ctx);
  return {
    hasPremium,
    cardCount,
    cardLimit: hasPremium ? null : FREE_TIER_LIMIT,
    canCreateCard: hasPremium || canCreateCard,
  };
});

/** `cardAllowance` as a Promise. */
export const readCardAllowance = (
  ctx: Pick<ReadContext, "env" | "global" | "now" | "vault">,
  userId: string
) => runRejectingAsThrown(cardAllowance(ctx, userId));

/** `readAccountLocale`: the chosen language, or English. */
export const readAccountLocale = (ctx: Pick<ReadContext, "vault">): string =>
  readLocale(ctx.vault);

/** `getAppBaseUrl`: the web app links in answers point at. */
export const appBaseUrl = (
  ctx: Pick<ReadContext, "env">,
  requestUrl: string
): string => appBaseUrlFor(ctx.env, requestUrl);
