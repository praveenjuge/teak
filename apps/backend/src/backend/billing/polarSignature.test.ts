import { createHmac } from "node:crypto";
import {
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import * as globalSchema from "../global/schema";
import { selectRows, testGlobal } from "../test/storage";
import { type Scenario, scenario } from "../test/vaultScenario";
import { polarWebhook } from "./polar";

// Which requests `polarWebhook` takes as Polar's, and what it stores of a
// product. polar.test.ts covers the events themselves, through the app.

const SECRET = "polar_whs_test_secret";
const RAW_KEY = "0123456789abcdef";
let world: Scenario;

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
    })
  )
);

const product = {
  id: "prod_1",
  created_at: "2026-01-01T00:00:00Z",
  modified_at: null,
  name: "Teak Pro",
  description: null,
  recurring_interval: "month",
  is_recurring: true,
  is_archived: false,
  organization_id: "org_1",
  metadata: {},
  prices: [
    {
      id: "price_1",
      created_at: "2026-01-01T00:00:00Z",
      modified_at: null,
      product_id: "prod_1",
      amount_type: "fixed",
      is_archived: false,
      source: "catalog",
      price_amount: 500,
      price_currency: "usd",
      tax_behavior: null,
    },
  ],
  benefits: [],
  medias: [],
};

interface Delivery {
  body?: string;
  key?: string;
  secondsAgo?: number;
  secret?: string;
  signatures?: (valid: string) => string;
}

const deliver = Effect.fnUntraced(function* ({
  body = JSON.stringify({ type: "product.updated", data: product }),
  key = SECRET,
  secondsAgo = 0,
  secret = SECRET,
  signatures = (valid) => valid,
}: Delivery = {}) {
  const sentAt = String(Math.floor(Date.now() / 1000) - secondsAgo);
  const mac = createHmac("sha256", key)
    .update(`msg_1.${sentAt}.${body}`)
    .digest("base64");
  return yield* polarWebhook(
    new Request("https://teak-api.test/polar/events", {
      method: "POST",
      headers: {
        "webhook-id": "msg_1",
        "webhook-timestamp": sentAt,
        "webhook-signature": signatures(`v1,${mac}`),
      },
      body,
    }),
    { GLOBAL_DB: world.d1, POLAR_WEBHOOK_SECRET: secret },
    () => Effect.void
  );
});

const products = () =>
  selectRows(testGlobal(world.d1), globalSchema.billingProducts);

describe("Polar's webhook signature", () => {
  const cases: [string, Delivery, number][] = [
    ["Polar's own signature", {}, 202],
    ["one sent just under five minutes ago", { secondsAgo: 290 }, 202],
    ["a replay from over five minutes ago", { secondsAgo: 310 }, 403],
    ["a time over five minutes ahead", { secondsAgo: -310 }, 403],
    [
      "a second signature, as sent while a secret is rotated",
      { signatures: (valid) => `v1,AAAA ${valid}` },
      202,
    ],
    [
      "another signature version",
      { signatures: (valid) => valid.replace("v1,", "v2,") },
      403,
    ],
    ["a signature cut short", { signatures: () => "v1,AAAA" }, 403],
    ["an empty signature", { signatures: () => "v1," }, 403],
    ["another secret's signature", { key: "someone-else" }, 403],
    [
      "a whsec_ secret, signed with the bytes it encodes",
      { key: RAW_KEY, secret: `whsec_${btoa(RAW_KEY)}` },
      202,
    ],
    [
      "a whsec_ secret copied without its padding",
      { key: RAW_KEY, secret: `whsec_${btoa(RAW_KEY).replace(/[=]+$/, "")}` },
      202,
    ],
  ];

  for (const [name, delivery, status] of cases) {
    it.live(`answers ${status} to ${name}`, () =>
      Effect.gen(function* () {
        const answer = yield* deliver(delivery);
        expect(answer.status).toBe(status);
        expect(yield* products()).toHaveLength(status === 202 ? 1 : 0);
      })
    );
  }
});

describe("Polar's payloads", () => {
  it.live("stores a product with its price", () =>
    Effect.gen(function* () {
      yield* deliver();
      const [row] = yield* products();
      expect(row).toMatchObject({
        id: "prod_1",
        organizationId: "org_1",
        createdAt: "2026-01-01T00:00:00.000Z",
        prices: [
          {
            id: "price_1",
            amountType: "fixed",
            priceAmount: 500,
            priceCurrency: "usd",
            recurringInterval: "month",
            type: "recurring",
          },
        ],
      });
    })
  );

  // The route answers a failure with a 5xx, and Polar sends the event again.
  it.live("fails on a subscription it can't read, storing nothing", () =>
    Effect.gen(function* () {
      const failed = yield* Effect.flip(
        deliver({
          body: JSON.stringify({
            type: "subscription.updated",
            data: { id: "sub_1" },
          }),
        })
      );
      expect(failed._tag).toBe("PolarMirrorFailed");
      expect(
        yield* selectRows(
          testGlobal(world.d1),
          globalSchema.billingSubscriptions
        )
      ).toEqual([]);
    })
  );
});
