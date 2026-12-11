import {
  billingReturnUrls,
  isApprovedPolarProductId,
} from "@teak/shared/polarPlans";
import { normalizeErrorClass } from "@teak/shared/telemetry";
import { eq } from "drizzle-orm";
import { Cause, Effect, Schema } from "effect";
import { readSetting, settings } from "../../services/config";
import { causeMessage, thrownBy } from "../background/causeMessage";
import { requirePolarApi } from "../billing/polar";
import { billingCustomers } from "../global/schema";
import { appBaseUrl } from "../reads/appUrl";
import { appError, refuse } from "../writes/context";
import { queueBackendEvent } from "../writes/outbox";
import {
  type AccountContext,
  type AccountWrites,
  accountWrite,
} from "./context";
import { billingDisabled, currentSubscription, profileOf } from "./profile";

// Plan checkout and the billing portal (`billing.ts`): Polar links for the
// signed-in owner. A new Polar customer is mapped to the owner in D1
// `billing_customers`. Its analytics events wait in the owner's vault
// outbox.

// Polar's sandbox refuses mail domains that can't receive mail, so a dev
// deployment's seeded accounts on reserved domains get an alias on Teak's own
// domain (`polarCustomerIdentity`); production always uses the real address.
const DEV_POLAR_CUSTOMER_EMAIL_DOMAIN = "teakvault.com";
const RESERVED_EMAIL_DOMAIN =
  /(^|\.)(example\.(com|net|org)|example|test|invalid|localhost)$/;

const customerIdentity = (
  ctx: AccountContext,
  user: { email: string; teakUserId: string }
): { email: string; metadata: Record<string, string> } => {
  const domain = user.email.split("@").pop()?.toLowerCase() ?? "";
  const isDev = readSetting(ctx.env, settings.devDeployment);
  if (!(isDev && RESERVED_EMAIL_DOMAIN.test(domain))) {
    return { email: user.email, metadata: { userId: user.teakUserId } };
  }
  const alias = user.teakUserId.replace(/[^A-Za-z0-9_-]/g, "-");
  return {
    email: `teak-dev+${alias}@${DEV_POLAR_CUSTOMER_EMAIL_DOMAIN}`,
    metadata: { userId: user.teakUserId, email: user.email },
  };
};

/** Settings › Plan in the web app, for Polar's back links. */
const planReturnUrls = (ctx: AccountContext) => {
  const { returnUrl, successUrl } = billingReturnUrls(
    appBaseUrl(ctx.env, ctx.requestUrl)
  );
  return { return_url: returnUrl, success_url: successUrl };
};

/** A Polar API call threw or rejected. */
export class PolarCallFailed extends Schema.TaggedError<PolarCallFailed>()(
  "PolarCallFailed",
  { cause: Schema.Defect() }
) {}

/** One call on the Polar client, failing with what it threw. */
const polar = <T>(
  ctx: AccountContext,
  call: (api: ReturnType<typeof requirePolarApi>) => PromiseLike<T>
): Effect.Effect<T, PolarCallFailed> =>
  Effect.tryPromise({
    try: () => Promise.resolve().then(() => call(requirePolarApi(ctx.env))),
    catch: (cause) => new PolarCallFailed({ cause }),
  });

const billingEnabled = (ctx: AccountContext) =>
  billingDisabled(ctx)
    ? Effect.fail(
        refuse("BILLING_DISABLED", "Billing is off on this deployment.")
      )
    : Effect.void;

/** `getUserInfo`: the session's owner and address. */
const billingUser = Effect.fn("billing.user")(function* (ctx: AccountContext) {
  const profile = yield* profileOf(ctx);
  if (!profile) {
    return yield* Effect.fail(appError("User not found"));
  }
  return { teakUserId: profile._id, email: profile.email };
});

const customerRow = Effect.fn("billing.customerRow")(function* (
  ctx: AccountContext,
  teakUserId: string
) {
  const rows = yield* ctx.d1((db) =>
    db
      .select()
      .from(billingCustomers)
      .where(eq(billingCustomers.userId, teakUserId))
      .limit(2)
  );
  if (rows.length > 1) {
    return yield* Effect.die(
      new Error("unique() query returned more than one result")
    );
  }
  return rows[0] ?? null;
});

/**
 * `ensurePolarCustomer`: the owner's Polar customer, made on first checkout.
 * Two checkouts at once may both make one; the first mapping stays, and the
 * other customer is deleted.
 */
const ensurePolarCustomer = Effect.fn("billing.ensureCustomer")(function* (
  ctx: AccountContext,
  user: { email: string; teakUserId: string }
) {
  const existing = yield* customerRow(ctx, user.teakUserId);
  if (existing) {
    return existing.id;
  }
  const created = yield* polar(ctx, (api) =>
    api.customers.create(customerIdentity(ctx, user))
  );
  if (!created.id) {
    return yield* Effect.die(new Error("Customer not created"));
  }
  yield* ctx.d1((db) =>
    db
      .insert(billingCustomers)
      .values({ id: created.id, userId: user.teakUserId })
      .onConflictDoNothing()
  );
  const stored = yield* customerRow(ctx, user.teakUserId);
  if (!stored) {
    return yield* Effect.die(new Error("Customer not stored"));
  }
  if (stored.id !== created.id) {
    yield* polar(ctx, (api) => api.customers.delete(created.id)).pipe(
      Effect.catch((failed) =>
        Effect.logError("[billing] duplicate customer not deleted", {
          error: causeMessage(Cause.fail(failed)),
        })
      )
    );
  }
  return stored.id;
});

export const BILLING_WRITES: AccountWrites = {
  "billing:createCheckoutLink": accountWrite(
    Schema.Struct({ productId: Schema.String }),
    Effect.fn("billing.checkoutLink")(function* (ctx, { productId }) {
      yield* billingEnabled(ctx);
      const user = yield* billingUser(ctx);
      return yield* Effect.gen(function* () {
        if (!isApprovedPolarProductId(productId)) {
          return yield* Effect.fail(appError("Invalid product"));
        }
        const customerId = yield* ensurePolarCustomer(ctx, user);
        const checkout = yield* polar(ctx, (api) =>
          api.checkouts.create({
            products: [productId],
            allow_discount_codes: true,
            customer_id: customerId,
            ...planReturnUrls(ctx),
          })
        );
        return checkout.url;
      }).pipe(
        Effect.tapCause((cause) =>
          ctx.writing((w) =>
            queueBackendEvent(w, "checkout_failed", user.teakUserId, {
              error_class: normalizeErrorClass(thrownBy(cause)),
            })
          )
        )
      );
    })
  ),
  "billing:createCustomerPortal": accountWrite(
    Schema.Struct({}),
    Effect.fn("billing.customerPortal")(function* (ctx) {
      yield* billingEnabled(ctx);
      const user = yield* billingUser(ctx);
      return yield* Effect.gen(function* () {
        const subscription = yield* currentSubscription(ctx, user.teakUserId);
        if (!subscription?.customerId) {
          return yield* Effect.fail(appError("No active subscription found"));
        }
        const session = yield* polar(ctx, (api) =>
          api.customerSessions.create({
            customer_id: subscription.customerId,
            return_url: planReturnUrls(ctx).return_url,
          })
        );
        yield* ctx.writing((w) =>
          queueBackendEvent(w, "billing_portal_opened", user.teakUserId, {})
        );
        return session.customer_portal_url;
      }).pipe(
        Effect.tapCause((cause) =>
          Effect.logError("[billing] portal failed", {
            error: causeMessage(cause),
          })
        )
      );
    })
  ),
};
