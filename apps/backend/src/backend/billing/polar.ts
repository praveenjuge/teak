import type { D1Client } from "@effect/sql-d1";
import { Clock, Data, Effect, Result, Schema } from "effect";
import { Base64 } from "effect/encoding";
import { readSecret, settings } from "../../services/config";
import { verifyHmacSha256 } from "../../services/crypto";
import {
  asGlobalFailure,
  type GlobalDatabaseFailed,
  globalSqlClient,
} from "../../services/globalDatabase";
import { decodeRow, encodeDocument, type Row } from "../documents/codec";
import { globalStore } from "../documents/store";
import { codecFor, documentTable } from "../documents/tables";

// Polar's webhook: it mirrors Polar's subscriptions and products into D1
// `billing_subscriptions` and `billing_products` for the plan reads
// (src/backend/account/profile.ts). The calls Teak makes to Polar are in
// polarApi.ts.

export interface PolarWebhookEnv {
  POLAR_WEBHOOK_SECRET?: string;
}

/** Polar's webhook couldn't be mirrored into D1. */
export class PolarMirrorFailed extends Data.TaggedError("PolarMirrorFailed")<{
  readonly message: string;
}> {}

const Text = Schema.optional(Schema.NullOr(Schema.String));
const Count = Schema.optional(Schema.NullOr(Schema.Number));
const Flag = Schema.optional(Schema.NullOr(Schema.Boolean));
const Json = Schema.optional(Schema.Unknown);
const Fields = Schema.Record(Schema.String, Schema.Unknown);

// What the mirror reads of Polar's payloads. Only what a D1 row can't do
// without is required: a field Polar drops or leaves out must not stop a
// subscription from being stored.
const Subscription = Schema.Struct({
  id: Schema.String,
  customer_id: Schema.String,
  created_at: Schema.String,
  modified_at: Text,
  product_id: Schema.String,
  checkout_id: Text,
  amount: Count,
  currency: Text,
  recurring_interval: Text,
  recurring_interval_count: Count,
  status: Schema.String,
  current_period_start: Schema.String,
  current_period_end: Text,
  cancel_at_period_end: Schema.Boolean,
  customer_cancellation_reason: Text,
  customer_cancellation_comment: Text,
  started_at: Text,
  ended_at: Text,
  metadata: Fields,
  discount_id: Text,
  canceled_at: Text,
  ends_at: Text,
  trial_start: Text,
  trial_end: Text,
  seats: Count,
  custom_field_data: Json,
});
type Subscription = typeof Subscription.Type;

const ProductPrice = Schema.Struct({
  id: Schema.String,
  product_id: Text,
  amount_type: Text,
  is_archived: Flag,
  created_at: Text,
  modified_at: Text,
  source: Text,
  price_currency: Text,
  price_amount: Count,
  minimum_amount: Count,
  maximum_amount: Count,
  preset_amount: Count,
  seat_tiers: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        tiers: Schema.Array(
          Schema.Struct({
            min_seats: Count,
            max_seats: Count,
            price_per_seat: Count,
          })
        ),
      })
    )
  ),
  unit_amount: Json,
  cap_amount: Count,
  meter_id: Text,
  meter: Json,
});
type ProductPrice = typeof ProductPrice.Type;

const Product = Schema.Struct({
  id: Schema.String,
  organization_id: Schema.String,
  name: Schema.String,
  description: Text,
  is_recurring: Schema.Boolean,
  is_archived: Schema.Boolean,
  created_at: Schema.String,
  modified_at: Text,
  recurring_interval: Text,
  recurring_interval_count: Count,
  metadata: Json,
  trial_interval: Text,
  trial_interval_count: Count,
  prices: Schema.Array(ProductPrice),
  medias: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      organization_id: Text,
      name: Text,
      path: Text,
      mime_type: Text,
      size: Count,
      storage_version: Text,
      checksum_etag: Text,
      checksum_sha256_base64: Text,
      checksum_sha256_hex: Text,
      created_at: Text,
      last_modified_at: Text,
      version: Text,
      is_uploaded: Flag,
      size_readable: Text,
      public_url: Text,
    })
  ),
  benefits: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        created_at: Text,
        modified_at: Text,
        type: Text,
        description: Text,
        selectable: Flag,
        deletable: Flag,
        organization_id: Text,
        metadata: Json,
        properties: Json,
      })
    )
  ),
});
type Product = typeof Product.Type;

const Customer = Schema.Struct({ external_id: Text, metadata: Fields });

const WebhookEvent = Schema.fromJsonString(
  Schema.Struct({ type: Json, data: Json })
);

/** Reads part of a signed payload; Polar sends a refused one again. */
const readPayload = <A, I>(
  what: string,
  schema: Schema.Codec<A, I>,
  payload: unknown
): Effect.Effect<A, PolarMirrorFailed> =>
  Schema.decodeUnknownEffect(schema)(payload).pipe(
    Effect.mapError(
      (error) =>
        new PolarMirrorFailed({
          message: `unreadable ${what}: ${error.message}`,
        })
    )
  );

// Polar's API is snake_case with date-times as strings; the D1 mirror keeps
// the camelCase fields and `toISOString` dates the 0.x SDK stored.
const iso = (date: string | null | undefined) =>
  date ? new Date(date).toISOString() : null;

const subscriptionRow = (subscription: Subscription) => ({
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

const productRow = (product: Product) => ({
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

const plain = (value: unknown) =>
  JSON.parse(JSON.stringify(value)) as Record<string, unknown>;

type PolarTable = "polar:subscriptions" | "polar:products";

/**
 * The component's `createSubscription`, `updateSubscription`,
 * `createProduct` and `updateProduct`: insert, or replace the stored row
 * unless it is newer (by `modifiedAt`), so a late webhook can't undo a
 * later one.
 */
const upsertPolarRow = Effect.fn("polar.upsertRow")(function* (
  sql: D1Client.D1Client,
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
  const [stored] = yield* asGlobalFailure(
    sql<Row>`SELECT * FROM ${sql(codec.name)} WHERE id = ${String(document.id)}`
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
  const result = yield* globalStore.write(sql, codec, [encoded.row]);
  const [failed] = result.failed;
  if (failed) {
    return yield* new PolarMirrorFailed({
      message: `${table}: ${failed.error}`,
    });
  }
});

export interface PolarAccountEvent {
  event: "checkout_completed" | "subscription_ended";
  plan: "pro" | "free";
  teakUserId: string;
}

/**
 * `polarCustomerOwnerId`: the Teak user a Polar customer belongs to, from its
 * metadata, else its external ID.
 */
const customerOwnerId = (
  customer: typeof Customer.Type
): string | undefined => {
  const fromMetadata = customer.metadata.userId;
  return typeof fromMetadata === "string"
    ? fromMetadata
    : (customer.external_id ?? undefined);
};

const TOLERANCE_SECONDS = 300;

/** Unpadded base64 is read too, as secrets are often copied without `=`. */
const base64Bytes = (value: string): Uint8Array | undefined =>
  Result.getOrUndefined(
    Base64.decode(value.padEnd(Math.ceil(value.length / 4) * 4, "="))
  );

/** Polar signs with the secret's own bytes, or those its base64 stands for. */
const signingKeys = (secret: string): (string | Uint8Array)[] => {
  const decoded = base64Bytes(secret.replace(/^whsec_/, ""));
  return decoded?.length ? [secret, decoded] : [secret];
};

/**
 * Why a request isn't a webhook Polar just signed, or null when it is
 * (Standard Webhooks: an HMAC over `<id>.<timestamp>.<body>`, at most five
 * minutes old, in any of the header's space-separated `v1,<base64>`).
 */
const signatureProblem = Effect.fnUntraced(function* (
  body: string,
  headers: Headers,
  secret: string
) {
  const id = headers.get("webhook-id");
  const sentAt = headers.get("webhook-timestamp");
  const signatures = headers.get("webhook-signature");
  if (!(id && sentAt && signatures)) {
    return "unsigned" as const;
  }
  const timestamp = Number(sentAt);
  const age = (yield* Clock.currentTimeMillis) / 1000 - timestamp;
  // Also refuses a timestamp that isn't a number.
  if (!(Math.abs(age) <= TOLERANCE_SECONDS)) {
    return "timestamp too old or too new" as const;
  }
  const signed = `${id}.${Math.floor(timestamp)}.${body}`;
  for (const signature of signatures.split(" ")) {
    const [version, value] = signature.split(",", 2);
    const tag = version === "v1" && value ? base64Bytes(value) : undefined;
    if (!tag) {
      continue;
    }
    for (const key of signingKeys(secret)) {
      if (yield* verifyHmacSha256(key, tag, signed)) {
        return null;
      }
    }
  }
  return "no matching signature" as const;
});

/** What an account's vault is told of a webhook that is about it. */
export interface PolarListeners<E> {
  /** Analytics events Teak's own handlers (`polarWebhookEvents`) send. */
  onAccountEvent: (event: PolarAccountEvent) => Effect.Effect<void, E>;
  /** The account's subscription changed in D1. */
  onPlanChanged: (teakUserId: string) => Effect.Effect<void, E>;
}

/** The account the plan reads find a Polar customer's subscription for. */
const customerAccount = (sql: D1Client.D1Client, customerId: string) =>
  Effect.map(
    asGlobalFailure(
      sql<{
        userId: string;
      }>`SELECT user_id AS "userId" FROM billing_customers WHERE id = ${customerId} LIMIT 1`
    ),
    ([row]) => row?.userId
  );

/**
 * `POST /polar/events`, as the component's `registerRoutes` answers it: a
 * webhook signed with `POLAR_WEBHOOK_SECRET` is mirrored into D1 and
 * answered 202; a bad signature 403. A listener that fails fails the webhook,
 * which Polar then sends again.
 */
export const polarWebhook = Effect.fn("polar.webhook")(function* <E>(
  request: Request,
  env: PolarWebhookEnv & { GLOBAL_DB: D1Database },
  { onAccountEvent, onPlanChanged }: PolarListeners<E>
): Effect.fn.Return<Response, E | GlobalDatabaseFailed | PolarMirrorFailed> {
  const webhookSecret = readSecret(env, settings.polarWebhookSecret);
  if (!webhookSecret) {
    return new Response("Not found", { status: 404 });
  }
  const body = yield* Effect.promise(() => request.text());
  const problem = yield* signatureProblem(body, request.headers, webhookSecret);
  if (problem) {
    // A request without the signature headers isn't from Polar; a bad
    // signature may be a rotated secret, so that one stays an error.
    const log = problem === "unsigned" ? Effect.logWarning : Effect.logError;
    yield* log("[polar] webhook verification failed", problem);
    return new Response("Forbidden", { status: 403 });
  }
  const { data, type } = yield* readPayload("event", WebhookEvent, body);
  const sql = globalSqlClient(env.GLOBAL_DB);
  switch (type) {
    case "subscription.created":
    case "subscription.updated": {
      const subscription = yield* readPayload(type, Subscription, data);
      yield* upsertPolarRow(
        sql,
        "polar:subscriptions",
        subscriptionRow(subscription)
      );
      const account = yield* customerAccount(sql, subscription.customer_id);
      if (account) {
        yield* onPlanChanged(account);
      }
      break;
    }
    case "product.created":
    case "product.updated":
      yield* upsertPolarRow(
        sql,
        "polar:products",
        productRow(yield* readPayload(type, Product, data))
      );
      break;
    default:
      // Every other event is acknowledged, so Polar doesn't send it again.
      break;
  }
  if (type === "subscription.created" || type === "subscription.revoked") {
    const { customer } = yield* readPayload(
      type,
      Schema.Struct({ customer: Customer }),
      data
    );
    const teakUserId = customerOwnerId(customer);
    if (teakUserId) {
      yield* onAccountEvent(
        type === "subscription.created"
          ? { event: "checkout_completed", plan: "pro", teakUserId }
          : { event: "subscription_ended", plan: "free", teakUserId }
      );
    }
  }
  return new Response("Accepted", { status: 202 });
});
