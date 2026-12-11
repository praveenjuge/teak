import {
  billingReturnUrls,
  isApprovedPolarProductId,
} from "@teak/shared/polarPlans";
import { normalizeErrorClass } from "@teak/shared/telemetry";
import { eq } from "drizzle-orm";
import { Schema } from "effect";
import { readSetting, settings } from "../../services/config";
import { log } from "../../services/logging";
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
import {
  billingDisabled,
  readCurrentSubscription,
  sessionProfile,
} from "./profile";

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

const assertBillingEnabled = (ctx: AccountContext) => {
  if (billingDisabled(ctx)) {
    throw refuse("BILLING_DISABLED", "Billing is off on this deployment.");
  }
};

/** `getUserInfo`: the session's owner and address. */
const billingUser = async (ctx: AccountContext) => {
  const profile = await sessionProfile(ctx);
  if (!profile) {
    throw appError("User not found");
  }
  return { teakUserId: profile._id, email: profile.email };
};

const customerRow = async (ctx: AccountContext, teakUserId: string) => {
  const rows = await ctx.global
    .select()
    .from(billingCustomers)
    .where(eq(billingCustomers.userId, teakUserId))
    .limit(2);
  if (rows.length > 1) {
    throw new Error("unique() query returned more than one result");
  }
  return rows[0] ?? null;
};

/**
 * `ensurePolarCustomer`: the owner's Polar customer, made on first checkout.
 * Two checkouts at once may both make one; the first mapping stays, and the
 * other customer is deleted.
 */
const ensurePolarCustomer = async (
  ctx: AccountContext,
  user: { email: string; teakUserId: string }
): Promise<string> => {
  const existing = await customerRow(ctx, user.teakUserId);
  if (existing) {
    return existing.id;
  }
  const polar = requirePolarApi(ctx.env);
  const created = await polar.customers.create(customerIdentity(ctx, user));
  if (!created.id) {
    throw new Error("Customer not created");
  }
  await ctx.global
    .insert(billingCustomers)
    .values({ id: created.id, userId: user.teakUserId })
    .onConflictDoNothing();
  const stored = await customerRow(ctx, user.teakUserId);
  if (!stored) {
    throw new Error("Customer not stored");
  }
  if (stored.id !== created.id) {
    await polar.customers.delete(created.id).catch((error: unknown) => {
      log.error("[billing] duplicate customer not deleted", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }
  return stored.id;
};

export const BILLING_WRITES: AccountWrites = {
  "billing:createCheckoutLink": accountWrite(
    Schema.Struct({ productId: Schema.String }),
    async (ctx, { productId }) => {
      assertBillingEnabled(ctx);
      let teakUserId: string | undefined;
      try {
        const user = await billingUser(ctx);
        teakUserId = user.teakUserId;
        if (!isApprovedPolarProductId(productId)) {
          throw appError("Invalid product");
        }
        const customerId = await ensurePolarCustomer(ctx, user);
        const checkout = await requirePolarApi(ctx.env).checkouts.create({
          products: [productId],
          allow_discount_codes: true,
          customer_id: customerId,
          ...planReturnUrls(ctx),
        });
        return checkout.url;
      } catch (error) {
        if (teakUserId) {
          const owner = teakUserId;
          await ctx.vault((w) =>
            queueBackendEvent(w, "checkout_failed", owner, {
              error_class: normalizeErrorClass(error),
            })
          );
        }
        throw error;
      }
    }
  ),
  "billing:createCustomerPortal": accountWrite(
    Schema.Struct({}),
    async (ctx) => {
      assertBillingEnabled(ctx);
      const user = await billingUser(ctx);
      try {
        const subscription = await readCurrentSubscription(
          ctx,
          user.teakUserId
        );
        if (!subscription?.customerId) {
          throw appError("No active subscription found");
        }
        const session = await requirePolarApi(ctx.env).customerSessions.create({
          customer_id: subscription.customerId,
          return_url: planReturnUrls(ctx).return_url,
        });
        await ctx.vault((w) =>
          queueBackendEvent(w, "billing_portal_opened", user.teakUserId, {})
        );
        return session.customer_portal_url;
      } catch (error) {
        log.error("[billing] portal failed", {
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    }
  ),
};
