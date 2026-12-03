import { Polar } from "@polar-sh/sdk";
import type { Product } from "@polar-sh/sdk/models/components/product.js";
import type { Subscription } from "@polar-sh/sdk/models/components/subscription.js";
import {
  validateEvent,
  WebhookVerificationError,
} from "@polar-sh/sdk/webhooks.js";
import { decodeRow, encodeDocument, type Row } from "../copy/codec";
import { globalStore } from "../copy/store";
import { codecFor, copySpec } from "../copy/tables";

// Polar, as Teak's billing uses it (`billing/polar.ts`, the @convex-dev/polar
// component): the API client, and the webhook that mirrors Polar's
// subscriptions and products into D1 `billing_subscriptions` and
// `billing_products`, in the component's row shapes, so the plan reads
// (src/reads/account/profile.ts) and the account copy see the same rows
// Convex keeps.

/** Polar calls a request may wait on (`POLAR_TIMEOUT_MS`). */
const POLAR_TIMEOUT_MS = 15_000;

export interface PolarEnv {
  POLAR_ACCESS_TOKEN?: string;
  POLAR_SERVER?: string;
  POLAR_WEBHOOK_SECRET?: string;
}

/** `polarApi`: the Polar API, or null without an access token. */
export const polarApi = (env: PolarEnv): Polar | null =>
  env.POLAR_ACCESS_TOKEN
    ? new Polar({
        accessToken: env.POLAR_ACCESS_TOKEN,
        server: env.POLAR_SERVER === "production" ? "production" : "sandbox",
        timeoutMs: POLAR_TIMEOUT_MS,
      })
    : null;

/** `requirePolarApi`. */
export const requirePolarApi = (env: PolarEnv): Polar => {
  const client = polarApi(env);
  if (!client) {
    throw new Error("polar_not_configured");
  }
  return client;
};

const iso = (date: Date | null | undefined) => date?.toISOString() ?? null;

/** The component's `convertToDatabaseSubscription`. */
export const subscriptionRow = (subscription: Subscription) => ({
  id: subscription.id,
  customerId: subscription.customerId,
  createdAt: subscription.createdAt.toISOString(),
  modifiedAt: iso(subscription.modifiedAt),
  productId: subscription.productId,
  checkoutId: subscription.checkoutId,
  amount: subscription.amount,
  currency: subscription.currency,
  recurringInterval: subscription.recurringInterval,
  status: subscription.status,
  currentPeriodStart: subscription.currentPeriodStart.toISOString(),
  currentPeriodEnd: iso(subscription.currentPeriodEnd),
  cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
  customerCancellationReason: subscription.customerCancellationReason,
  customerCancellationComment: subscription.customerCancellationComment,
  startedAt: iso(subscription.startedAt),
  endedAt: iso(subscription.endedAt),
  metadata: subscription.metadata,
  discountId: subscription.discountId,
  canceledAt: iso(subscription.canceledAt),
  endsAt: iso(subscription.endsAt),
  recurringIntervalCount: subscription.recurringIntervalCount,
  trialStart: iso(subscription.trialStart),
  trialEnd: iso(subscription.trialEnd),
  seats: subscription.seats ?? null,
  customFieldData: subscription.customFieldData,
});

type ProductPrice = Product["prices"][number];

/** One price, as the component's `convertToDatabaseProduct` keeps it. */
const priceRow = (product: Product, price: ProductPrice) => {
  const base = {
    id: price.id,
    productId: price.productId,
    amountType: price.amountType,
    isArchived: price.isArchived,
    createdAt: price.createdAt.toISOString(),
    modifiedAt: iso(price.modifiedAt),
    recurringInterval: product.recurringInterval,
    type: product.isRecurring ? "recurring" : "one_time",
    source: price.source,
  };
  switch (price.amountType) {
    case "fixed":
      return {
        ...base,
        priceAmount: price.priceAmount,
        priceCurrency: price.priceCurrency,
      };
    case "custom":
      return {
        ...base,
        priceCurrency: price.priceCurrency,
        minimumAmount: price.minimumAmount,
        maximumAmount: price.maximumAmount,
        presetAmount: price.presetAmount,
      };
    case "seat_based":
      return {
        ...base,
        priceCurrency: price.priceCurrency,
        seatTiers: price.seatTiers?.tiers.map((tier) => ({
          minSeats: tier.minSeats,
          maxSeats: tier.maxSeats ?? null,
          pricePerSeat: tier.pricePerSeat,
        })),
      };
    case "metered_unit":
      return {
        ...base,
        priceCurrency: price.priceCurrency,
        unitAmount: price.unitAmount,
        capAmount: price.capAmount,
        meterId: price.meterId,
        meter: price.meter,
      };
    default:
      return base;
  }
};

/** The component's `convertToDatabaseProduct`. */
export const productRow = (product: Product) => ({
  id: product.id,
  organizationId: product.organizationId,
  name: product.name,
  description: product.description,
  isRecurring: product.isRecurring,
  isArchived: product.isArchived,
  createdAt: product.createdAt.toISOString(),
  modifiedAt: iso(product.modifiedAt),
  recurringInterval: product.recurringInterval,
  metadata: product.metadata,
  trialInterval: product.trialInterval,
  trialIntervalCount: product.trialIntervalCount,
  recurringIntervalCount: product.recurringIntervalCount,
  prices: product.prices.map((price) => priceRow(product, price)),
  medias: product.medias.map((media) => ({
    id: media.id,
    organizationId: media.organizationId,
    name: media.name,
    path: media.path,
    mimeType: media.mimeType,
    size: media.size,
    storageVersion: media.storageVersion,
    checksumEtag: media.checksumEtag,
    checksumSha256Base64: media.checksumSha256Base64,
    checksumSha256Hex: media.checksumSha256Hex,
    createdAt: media.createdAt.toISOString(),
    lastModifiedAt: iso(media.lastModifiedAt),
    version: media.version,
    isUploaded: media.isUploaded,
    sizeReadable: media.sizeReadable,
    publicUrl: media.publicUrl,
  })),
  benefits: product.benefits?.map((benefit) => ({
    id: benefit.id,
    createdAt: benefit.createdAt.toISOString(),
    modifiedAt: iso(benefit.modifiedAt),
    type: benefit.type,
    description: benefit.description,
    selectable: benefit.selectable,
    deletable: benefit.deletable,
    organizationId: benefit.organizationId,
    metadata: benefit.metadata,
    properties: benefit.properties,
  })),
});

/** JSON-safe: drops the `undefined` fields Convex would store as missing. */
const plain = (value: unknown) =>
  JSON.parse(JSON.stringify(value)) as Record<string, unknown>;

type PolarTable = "polar:subscriptions" | "polar:products";

/**
 * The component's `createSubscription`, `updateSubscription`,
 * `createProduct` and `updateProduct`: insert, or replace the stored row
 * unless it is newer (by `modifiedAt`), so a late webhook can't undo a
 * later one.
 */
export const upsertPolarRow = async (
  db: D1Database,
  table: PolarTable,
  document: Record<string, unknown>
): Promise<void> => {
  const spec = copySpec(table);
  if (spec?.home !== "global") {
    throw new Error(`not a D1 table: ${table}`);
  }
  const codec = codecFor(spec);
  const stored = await db
    .prepare(`SELECT * FROM "${codec.name}" WHERE "id" = ?`)
    .bind(document.id)
    .first<Row>();
  if (stored) {
    const existing = decodeRow(codec, stored);
    const incoming = (document.modifiedAt as string | null) ?? "";
    if (((existing.modifiedAt as string | null) ?? "") > incoming) {
      return;
    }
  }
  const encoded = encodeDocument(codec, plain(document));
  if ("error" in encoded) {
    throw new Error(`${table}: ${encoded.error}`);
  }
  const result = await globalStore.write(
    db,
    { codec, userId: "", where: spec.scope.where },
    [encoded.row]
  );
  const [failed] = result.failed;
  if (failed) {
    throw new Error(`${table}: ${failed.error}`);
  }
};

/** What a verified webhook asks of the account its customer belongs to. */
export interface PolarAccountEvent {
  event: "checkout_completed" | "subscription_ended";
  plan: "pro" | "free";
  teakUserId: string;
}

/**
 * `polarCustomerOwnerId`: the Teak user a Polar customer belongs to, from its
 * metadata, else its external ID.
 */
const customerOwnerId = (customer: {
  externalId?: string | null;
  metadata: Record<string, unknown>;
}): string | undefined => {
  const fromMetadata = customer.metadata.userId;
  return typeof fromMetadata === "string"
    ? fromMetadata
    : (customer.externalId ?? undefined);
};

/**
 * `POST /polar/events`, as the component's `registerRoutes` answers it: a
 * webhook signed with `POLAR_WEBHOOK_SECRET` is mirrored into D1 and
 * answered 202; a bad signature 403. `onAccountEvent` gets the analytics
 * events Teak's own handlers (`polarWebhookEvents`) send.
 */
export const handlePolarWebhook = async (
  request: Request,
  env: PolarEnv & { GLOBAL_DB: D1Database },
  onAccountEvent: (event: PolarAccountEvent) => Promise<void>
): Promise<Response> => {
  if (!env.POLAR_WEBHOOK_SECRET) {
    return new Response("Not found", { status: 404 });
  }
  const body = await request.text();
  let event: ReturnType<typeof validateEvent>;
  try {
    event = validateEvent(
      body,
      Object.fromEntries(request.headers.entries()),
      env.POLAR_WEBHOOK_SECRET
    );
  } catch (error) {
    if (error instanceof WebhookVerificationError) {
      console.error("[polar] webhook verification failed", error.message);
      return new Response("Forbidden", { status: 403 });
    }
    throw error;
  }
  switch (event.type) {
    case "subscription.created":
    case "subscription.updated":
      await upsertPolarRow(
        env.GLOBAL_DB,
        "polar:subscriptions",
        subscriptionRow(event.data)
      );
      break;
    case "product.created":
    case "product.updated":
      await upsertPolarRow(
        env.GLOBAL_DB,
        "polar:products",
        productRow(event.data)
      );
      break;
    default:
      break;
  }
  if (
    event.type === "subscription.created" ||
    event.type === "subscription.revoked"
  ) {
    const teakUserId = customerOwnerId(event.data.customer);
    if (teakUserId) {
      await onAccountEvent(
        event.type === "subscription.created"
          ? { event: "checkout_completed", plan: "pro", teakUserId }
          : { event: "subscription_ended", plan: "free", teakUserId }
      );
    }
  }
  return new Response("Accepted", { status: 202 });
};
