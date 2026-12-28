import { spyOn } from "bun:test";
import { createHmac } from "node:crypto";
import { POLAR_PLAN_IDS } from "@teak/shared/account/polarPlans";
import {
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { cardEntitlement } from "../account/profile";
import { createApp } from "../app";
import type { Env } from "../env";
import * as globalSchema from "../global/schema";
import { CLIENT_ID } from "../test/authKit";
import { selectRows, testGlobal } from "../test/storage";
import { type Scenario, scenario, TEAK_USER } from "../test/vaultScenario";
import type { PolarAccountEvent } from "./polar";

// `POST /polar/events` through the app: a webhook Polar signed is mirrored
// into D1 as the Polar component mirrors it, and the plan reads follow it.

const SECRET = "polar_whs_test_secret";
const PRODUCT = POLAR_PLAN_IDS.production.monthly;
let world: Scenario;
let events: PolarAccountEvent[];
let planChanges: string[];

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      events = [];
      planChanges = [];
    })
  )
);

const env = (extra: Partial<Env> = {}) =>
  ({
    WORKOS_CLIENT_ID: CLIENT_ID,
    GLOBAL_DB: world.d1,
    POLAR_WEBHOOK_SECRET: SECRET,
    USER_VAULT: {
      getByName: () => ({
        accountPlanChanged: (teakUserId: string) => {
          planChanges.push(teakUserId);
          return Promise.resolve();
        },
        recordAccountEvent: (event: PolarAccountEvent) => {
          events.push(event);
          return Promise.resolve();
        },
      }),
    },
    ...extra,
  }) as unknown as Env;

const app = createApp();

const customer = {
  id: "cus_1",
  created_at: "2026-12-01T00:00:00Z",
  modified_at: null,
  metadata: { userId: TEAK_USER },
  external_id: null,
  email: "reader@example.com",
  email_verified: true,
  name: null,
  billing_name: null,
  billing_address: null,
  tax_id: null,
  organization_id: "org_1",
  deleted_at: null,
  avatar_url: "https://avatars.example.test/r.png",
  type: "individual",
};

const product = {
  id: PRODUCT,
  created_at: "2026-01-01T00:00:00Z",
  modified_at: null,
  trial_interval: null,
  trial_interval_count: null,
  name: "Teak Pro",
  description: null,
  recurring_interval: "month",
  recurring_interval_count: 1,
  is_recurring: true,
  is_archived: false,
  organization_id: "org_1",
  metadata: {},
  prices: [],
  benefits: [],
  medias: [],
  attached_custom_fields: [],
  visibility: "public",
  meter_interval: null,
  meter_interval_count: null,
};

const subscription = (modifiedAt: string, status = "active") => ({
  id: "sub_1",
  created_at: "2026-12-01T00:00:00Z",
  modified_at: modifiedAt,
  amount: 500,
  currency: "usd",
  recurring_interval: "month",
  recurring_interval_count: 1,
  status,
  current_period_start: "2026-12-01T00:00:00Z",
  current_period_end: "2027-01-01T00:00:00Z",
  current_meter_period_start: null,
  current_meter_period_end: null,
  trial_start: null,
  trial_end: null,
  cancel_at_period_end: false,
  canceled_at: null,
  started_at: "2026-12-01T00:00:00Z",
  ends_at: null,
  ended_at: null,
  pause_at_period_end: false,
  paused_at: null,
  resumes_at: null,
  pending_update: null,
  customer_id: "cus_1",
  product_id: PRODUCT,
  discount_id: null,
  checkout_id: "chk_1",
  customer_cancellation_reason: null,
  customer_cancellation_comment: null,
  metadata: {},
  custom_field_data: {},
  customer,
  product,
  discount: null,
  prices: [],
  meters: [],
});

let messages = 0;

/** Signs as Polar does (Standard Webhooks), with the secret's own bytes. */
const sign = (secret: string, id: string, at: Date, body: string) =>
  `v1,${createHmac("sha256", secret)
    .update(`${id}.${Math.floor(at.getTime() / 1000)}.${body}`)
    .digest("base64")}`;

const deliver = Effect.fnUntraced(function* (
  payload: unknown,
  {
    secret = SECRET,
    extra = {},
  }: { extra?: Partial<Env>; secret?: string } = {}
) {
  const body = JSON.stringify(payload);
  const id = `msg_${++messages}`;
  const at = new Date();
  return yield* Effect.promise(() =>
    app.fetch(
      new Request("https://teak-api.test/polar/events", {
        method: "POST",
        headers: {
          "webhook-id": id,
          "webhook-timestamp": String(Math.floor(at.getTime() / 1000)),
          "webhook-signature": sign(secret, id, at, body),
        },
        body,
      }),
      env(extra)
    )
  );
});

const subscriptions = () =>
  selectRows(testGlobal(world.d1), globalSchema.billingSubscriptions);

describe("POST /polar/events", () => {
  it.live("mirrors a new subscription and reports the checkout", () =>
    Effect.gen(function* () {
      const answer = yield* deliver({
        type: "subscription.created",
        timestamp: "2026-12-02T00:00:00Z",
        data: subscription("2026-12-02T00:00:00Z"),
      });
      expect(answer.status).toBe(202);
      const [row] = yield* subscriptions();
      expect(row).toMatchObject({
        id: "sub_1",
        customerId: "cus_1",
        productId: PRODUCT,
        status: "active",
        currentPeriodStart: "2026-12-01T00:00:00.000Z",
        modifiedAt: "2026-12-02T00:00:00.000Z",
        endedAt: null,
        checkoutId: "chk_1",
      });
      expect(events).toEqual([
        { event: "checkout_completed", plan: "pro", teakUserId: TEAK_USER },
      ]);
    })
  );

  it.live("skips an update older than the stored row", () =>
    Effect.gen(function* () {
      yield* deliver({
        type: "subscription.updated",
        timestamp: "2026-12-03T00:00:00Z",
        data: subscription("2026-12-03T00:00:00Z", "past_due"),
      });
      yield* deliver({
        type: "subscription.updated",
        timestamp: "2026-12-02T00:00:00Z",
        data: subscription("2026-12-02T00:00:00Z", "active"),
      });
      expect((yield* subscriptions()).map((row) => row.status)).toEqual([
        "past_due",
      ]);
    })
  );

  it.live(
    "makes the account Pro once its customer, product and subscription are in",
    () =>
      Effect.gen(function* () {
        const ctx = {
          env: world.env,
          global: testGlobal(world.d1),
          now: Date.now(),
        };
        yield* world.put("polar:customers", [
          { id: "cus_1", userId: TEAK_USER, metadata: {} },
        ]);
        yield* deliver({
          type: "subscription.created",
          timestamp: "2026-12-02T00:00:00Z",
          data: subscription("2026-12-02T00:00:00Z"),
        });
        expect(yield* cardEntitlement(ctx, TEAK_USER)).toBe(false);
        // Its vault keeps the plan for its writes, so it is told each time.
        expect(planChanges).toEqual([TEAK_USER]);
        yield* deliver({
          type: "product.created",
          timestamp: "2026-12-02T00:00:00Z",
          data: product,
        });
        expect(yield* cardEntitlement(ctx, TEAK_USER)).toBe(true);
      })
  );

  it.live(
    "fails the webhook when the vault can't be told, so Polar retries",
    () =>
      Effect.gen(function* () {
        yield* world.put("polar:customers", [
          { id: "cus_1", userId: TEAK_USER, metadata: {} },
        ]);
        const answer = yield* deliver(
          {
            type: "subscription.updated",
            timestamp: "2026-12-02T00:00:00Z",
            data: subscription("2026-12-02T00:00:00Z"),
          },
          {
            extra: {
              USER_VAULT: {
                getByName: () => ({
                  accountPlanChanged: () => Promise.reject(new Error("reset")),
                }),
              } as unknown as Env["USER_VAULT"],
            },
          }
        );
        expect(answer.status).toBe(500);
      })
  );

  it.live("keeps Polar's microsecond times in the stored ISO form", () =>
    Effect.gen(function* () {
      yield* deliver({
        type: "subscription.updated",
        timestamp: "2026-12-04T09:30:15.123456Z",
        data: subscription("2026-12-04T09:30:15.123456Z"),
      });
      const [row] = yield* subscriptions();
      expect(row?.modifiedAt).toBe("2026-12-04T09:30:15.123Z");
    })
  );

  it.live("acknowledges a signed event type it doesn't know", () =>
    Effect.gen(function* () {
      const answer = yield* deliver({
        type: "subscription.reticulated",
        timestamp: "2026-12-02T00:00:00Z",
        data: {},
      });
      expect(answer.status).toBe(202);
      expect(yield* subscriptions()).toEqual([]);
      expect(events).toEqual([]);
    })
  );

  it.live("reports a revoked subscription as the end of Pro", () =>
    Effect.gen(function* () {
      const answer = yield* deliver({
        type: "subscription.revoked",
        timestamp: "2026-12-05T00:00:00Z",
        data: subscription("2026-12-05T00:00:00Z", "canceled"),
      });
      expect(answer.status).toBe(202);
      expect(events).toEqual([
        { event: "subscription_ended", plan: "free", teakUserId: TEAK_USER },
      ]);
    })
  );

  it.live("refuses a signature it can't verify", () =>
    Effect.gen(function* () {
      const forged = yield* deliver(
        {
          type: "product.created",
          timestamp: "2026-12-02T00:00:00Z",
          data: product,
        },
        { secret: "someone-else" }
      );
      expect(forged.status).toBe(403);
      expect(yield* subscriptions()).toEqual([]);
    })
  );

  // Unsigned requests are scanners, not Polar, so they don't page anyone;
  // a bad signature may be a rotated secret and stays an error.
  it.live("refuses an unsigned request with a warning, not an error", () =>
    Effect.gen(function* () {
      const warn = spyOn(console, "warn").mockImplementation(() => undefined);
      const error = spyOn(console, "error").mockImplementation(() => undefined);
      yield* Effect.gen(function* () {
        const unsigned = yield* Effect.promise(() =>
          app.fetch(
            new Request("https://teak-api.test/polar/events", {
              method: "POST",
              body: "{}",
            }),
            env()
          )
        );
        expect(unsigned.status).toBe(403);
        const logged = (calls: unknown[][]) =>
          calls
            .flat()
            .map((part) => Bun.inspect(part))
            .join(" ");
        expect(logged(warn.mock.calls)).toContain(
          "[polar] webhook verification failed"
        );
        expect(logged(error.mock.calls)).not.toContain("[polar]");
        yield* deliver(
          {
            type: "product.created",
            timestamp: "2026-12-02T00:00:00Z",
            data: product,
          },
          { secret: "someone-else" }
        );
        expect(logged(error.mock.calls)).toContain(
          "[polar] webhook verification failed"
        );
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            warn.mockRestore();
            error.mockRestore();
          })
        )
      );
    })
  );
});
