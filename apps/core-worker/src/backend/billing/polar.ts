import { createPolar, type models, webhooks } from "@polar-sh/sdk/2026-10";
import { Data, Effect, Schema } from "effect";
import { readSecret, settings } from "../../services/config";
import { GlobalDatabaseFailed } from "../../services/globalDatabase";
import { promised, runRejectingAsThrown } from "../background/causeMessage";
import { decodeRow, encodeDocument, type Row } from "../documents/codec";
import { globalStore } from "../documents/store";
import { codecFor, documentTable } from "../documents/tables";

// Polar, as Teak's billing uses it: the API client, and the webhook that
// mirrors Polar's subscriptions and products into D1 `billing_subscriptions`
// and `billing_products` for the plan reads (src/backend/account/profile.ts).

/** Seconds a Polar call may wait. */
const POLAR_TIMEOUT_SECONDS = 15;

type Polar = ReturnType<typeof createPolar>;
type Product = models.Product;
type Subscription = models.Subscription;

export interface PolarEnv {
  POLAR_ACCESS_TOKEN?: string;
  POLAR_SERVER?: string;
  POLAR_WEBHOOK_SECRET?: string;
}

/** A Polar API call threw, or no access token is configured. */
export class PolarCallFailed extends Schema.TaggedError<PolarCallFailed>()(
  "PolarCallFailed",
  { cause: Schema.Defect() }
) {}

/** Polar's webhook couldn't be mirrored into D1. */
export class PolarMirrorFailed extends Data.TaggedError("PolarMirrorFailed")<{
  readonly message: string;
}> {}

/** `polarApi`: the Polar API, or null without an access token. */
const polarApi = (env: PolarEnv): Polar | null => {
  const accessToken = readSecret(env, settings.polarAccessToken);
  return accessToken
    ? createPolar({
        accessToken,
        environment:
          env.POLAR_SERVER === "production" ? "production" : "sandbox",
        timeout: POLAR_TIMEOUT_SECONDS,
        // Teak sends no usage events, so no in-memory event queue.
        eventQueue: null,
      })
    : null;
};

/**
 * One call on the Polar API (`requirePolarApi`), failing with
 * `PolarCallFailed` for what it threw or a missing access token.
 */
export const polarCall = <T>(
  env: PolarEnv,
  call: (api: Polar) => PromiseLike<T>
): Effect.Effect<T, PolarCallFailed> =>
  Effect.tryPromise({
    try: () =>
      Promise.resolve().then(() => {
        const api = polarApi(env);
        if (!api) {
          throw new Error("polar_not_configured");
        }
        return call(api);
      }),
    catch: (cause) => new PolarCallFailed({ cause }),
  }).pipe(Effect.withSpan("Polar.call"));

// Polar's API is snake_case with date-times as strings; the D1 mirror keeps
// the camelCase fields and `toISOString` dates the 0.x SDK stored.
const iso = (date: string | null | undefined) =>
  date ? new Date(date).toISOString() : null;

/** The component's `convertToDatabaseSubscription`. */
export const subscriptionRow = (subscription: Subscription) => ({
  id: subscription.id,
  customerId: subscription.customer_id,
  createdAt: iso(subscription.created_at),
  modifiedAt: iso(subscription.modified_at),
  productId: subscription.product_id,
  checkoutId: subscription.checkout_id,
  amount: subscription.amount,
  currency: subscription.currency,
  recurringInterval: subscription.recurring_interval,
  status: subscription.status,
  currentPeriodStart: iso(subscription.current_period_start),
  currentPeriodEnd: iso(subscription.current_period_end),
  cancelAtPeriodEnd: subscription.cancel_at_period_end,
  customerCancellationReason: subscription.customer_cancellation_reason,
  customerCancellationComment: subscription.customer_cancellation_comment,
  startedAt: iso(subscription.started_at),
  endedAt: iso(subscription.ended_at),
  metadata: subscription.metadata,
  discountId: subscription.discount_id,
  canceledAt: iso(subscription.canceled_at),
  endsAt: iso(subscription.ends_at),
  recurringIntervalCount: subscription.recurring_interval_count,
  trialStart: iso(subscription.trial_start),
  trialEnd: iso(subscription.trial_end),
  seats: subscription.seats ?? null,
  customFieldData: subscription.custom_field_data,
});

type ProductPrice = Product["prices"][number];

/** One price, as the component's `convertToDatabaseProduct` keeps it. */
const priceRow = (product: Product, price: ProductPrice) => {
  const base = {
    id: price.id,
    productId: price.product_id,
    amountType: price.amount_type,
    isArchived: price.is_archived,
    createdAt: iso(price.created_at),
    modifiedAt: iso(price.modified_at),
    recurringInterval: product.recurring_interval,
    type: product.is_recurring ? "recurring" : "one_time",
    source: price.source,
  };
  switch (price.amount_type) {
    case "fixed":
      return {
        ...base,
        priceAmount: price.price_amount,
        priceCurrency: price.price_currency,
      };
    case "custom":
      return {
        ...base,
        priceCurrency: price.price_currency,
        minimumAmount: price.minimum_amount,
        maximumAmount: price.maximum_amount,
        presetAmount: price.preset_amount,
      };
    case "seat_based":
      return {
        ...base,
        priceCurrency: price.price_currency,
        seatTiers: price.seat_tiers?.tiers.map((tier) => ({
          minSeats: tier.min_seats,
          maxSeats: tier.max_seats ?? null,
          pricePerSeat: tier.price_per_seat,
        })),
      };
    case "metered_unit":
      return {
        ...base,
        priceCurrency: price.price_currency,
        unitAmount: price.unit_amount,
        capAmount: price.cap_amount,
        meterId: price.meter_id,
        meter: price.meter,
      };
    default:
      return base;
  }
};

/** The component's `convertToDatabaseProduct`. */
export const productRow = (product: Product) => ({
  id: product.id,
  organizationId: product.organization_id,
  name: product.name,
  description: product.description,
  isRecurring: product.is_recurring,
  isArchived: product.is_archived,
  createdAt: iso(product.created_at),
  modifiedAt: iso(product.modified_at),
  recurringInterval: product.recurring_interval,
  metadata: product.metadata,
  trialInterval: product.trial_interval,
  trialIntervalCount: product.trial_interval_count,
  recurringIntervalCount: product.recurring_interval_count,
  prices: product.prices.map((price) => priceRow(product, price)),
  medias: product.medias.map((media) => ({
    id: media.id,
    organizationId: media.organization_id,
    name: media.name,
    path: media.path,
    mimeType: media.mime_type,
    size: media.size,
    storageVersion: media.storage_version,
    checksumEtag: media.checksum_etag,
    checksumSha256Base64: media.checksum_sha256_base64,
    checksumSha256Hex: media.checksum_sha256_hex,
    createdAt: iso(media.created_at),
    lastModifiedAt: iso(media.last_modified_at),
    version: media.version,
    isUploaded: media.is_uploaded,
    sizeReadable: media.size_readable,
    publicUrl: media.public_url,
  })),
  benefits: product.benefits?.map((benefit) => ({
    id: benefit.id,
    createdAt: iso(benefit.created_at),
    modifiedAt: iso(benefit.modified_at),
    type: benefit.type,
    description: benefit.description,
    selectable: benefit.selectable,
    deletable: benefit.deletable,
    organizationId: benefit.organization_id,
    metadata: benefit.metadata,
    properties: benefit.properties,
  })),
});

/** JSON-safe: drops `undefined` fields, so they are stored as missing. */
const plain = (value: unknown) =>
  JSON.parse(JSON.stringify(value)) as Record<string, unknown>;

type PolarTable = "polar:subscriptions" | "polar:products";

/**
 * The component's `createSubscription`, `updateSubscription`,
 * `createProduct` and `updateProduct`: insert, or replace the stored row
 * unless it is newer (by `modifiedAt`), so a late webhook can't undo a
 * later one.
 */
export const upsertPolarRow = Effect.fn("polar.upsertRow")(function* (
  db: D1Database,
  table: PolarTable,
  document: Record<string, unknown>
): Effect.fn.Return<void, GlobalDatabaseFailed | PolarMirrorFailed> {
  const spec = documentTable(table);
  if (spec?.home !== "global") {
    return yield* new PolarMirrorFailed({
      message: `not a D1 table: ${table}`,
    });
  }
  const codec = codecFor(spec);
  const stored = yield* d1(() =>
    db
      .prepare(`SELECT * FROM "${codec.name}" WHERE "id" = ?`)
      .bind(document.id)
      .first<Row>()
  );
  if (stored) {
    const existing = decodeRow(codec, stored);
    const incoming = (document.modifiedAt as string | null) ?? "";
    if (((existing.modifiedAt as string | null) ?? "") > incoming) {
      return;
    }
  }
  const encoded = encodeDocument(codec, plain(document));
  if ("error" in encoded) {
    return yield* new PolarMirrorFailed({
      message: `${table}: ${encoded.error}`,
    });
  }
  const result = yield* d1(() => globalStore.write(db, codec, [encoded.row]));
  const [failed] = result.failed;
  if (failed) {
    return yield* new PolarMirrorFailed({
      message: `${table}: ${failed.error}`,
    });
  }
});

const d1 = <T>(run: () => PromiseLike<T>) =>
  Effect.tryPromise({
    try: () => Promise.resolve().then(run),
    catch: (cause) => new GlobalDatabaseFailed({ cause }),
  });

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
  external_id?: string | null;
  metadata: Record<string, unknown>;
}): string | undefined => {
  const fromMetadata = customer.metadata.userId;
  return typeof fromMetadata === "string"
    ? fromMetadata
    : (customer.external_id ?? undefined);
};

type WebhookEvent = Awaited<ReturnType<typeof webhooks.validateEvent>>;

/** The signature check's answer: the event, or the response that ends it. */
const verifiedEvent = (
  body: string,
  headers: Record<string, string>,
  secret: string
): Effect.Effect<WebhookEvent | Response> =>
  Effect.tryPromise({
    try: () => webhooks.validateEvent(body, headers, secret),
    catch: (error): unknown => error,
  }).pipe(
    Effect.catch((error) => {
      if (error instanceof webhooks.PolarWebhookVerificationError) {
        return Effect.as(
          Effect.logError("[polar] webhook verification failed", error.message),
          new Response("Forbidden", { status: 403 })
        );
      }
      if (error instanceof webhooks.PolarWebhookUnknownTypeError) {
        // Signed, but newer than this SDK's API version: acknowledge it so
        // Polar doesn't retry, as for any event Teak doesn't mirror.
        return Effect.as(
          Effect.logWarning("[polar] unknown webhook type", error.eventType),
          new Response("Accepted", { status: 202 })
        );
      }
      return Effect.die(error);
    })
  );

/**
 * `POST /polar/events`, as the component's `registerRoutes` answers it: a
 * webhook signed with `POLAR_WEBHOOK_SECRET` is mirrored into D1 and
 * answered 202; a bad signature 403. `onAccountEvent` gets the analytics
 * events Teak's own handlers (`polarWebhookEvents`) send.
 */
export const polarWebhook = Effect.fn("polar.webhook")(function* <E>(
  request: Request,
  env: PolarEnv & { GLOBAL_DB: D1Database },
  onAccountEvent: (event: PolarAccountEvent) => Effect.Effect<void, E>
): Effect.fn.Return<Response, E | GlobalDatabaseFailed | PolarMirrorFailed> {
  const webhookSecret = readSecret(env, settings.polarWebhookSecret);
  if (!webhookSecret) {
    return new Response("Not found", { status: 404 });
  }
  const body = yield* Effect.promise(() => request.text());
  const event = yield* verifiedEvent(
    body,
    Object.fromEntries(request.headers.entries()),
    webhookSecret
  );
  if (event instanceof Response) {
    return event;
  }
  switch (event.type) {
    case "subscription.created":
    case "subscription.updated":
      yield* upsertPolarRow(
        env.GLOBAL_DB,
        "polar:subscriptions",
        subscriptionRow(event.data)
      );
      break;
    case "product.created":
    case "product.updated":
      yield* upsertPolarRow(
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
      yield* onAccountEvent(
        event.type === "subscription.created"
          ? { event: "checkout_completed", plan: "pro", teakUserId }
          : { event: "subscription_ended", plan: "free", teakUserId }
      );
    }
  }
  return new Response("Accepted", { status: 202 });
});

/** `polarWebhook` as a Promise that rejects as D1 or `onAccountEvent` did. */
export const handlePolarWebhook = (
  request: Request,
  env: PolarEnv & { GLOBAL_DB: D1Database },
  onAccountEvent: (event: PolarAccountEvent) => Promise<void>
): Promise<Response> =>
  runRejectingAsThrown(
    polarWebhook(request, env, (event) => promised(() => onAccountEvent(event)))
  );
