import { afterEach, describe, expect } from "bun:test";
import { it } from "@teak/effect-test";
import { Deferred, Effect, Exit, Fiber } from "effect";
import { until } from "../test/effects";
import { dispatchItems, parseDispatchItems } from "./dispatch";

const VAULT = { vault: "teak_user_1" };

const fakeWorkflow = (
  options: {
    errors?: Array<{ code: number; index: number; message: string }>;
    statuses?: Record<string, string>;
  } = {}
) => {
  const created: Array<{ id: string; params: unknown }> = [];
  const terminated: string[] = [];
  const binding = {
    createBatch: (batch: {
      instances: Array<{ id: string; params: unknown }>;
    }) => {
      created.push(...batch.instances);
      return Promise.resolve({ created: [], errors: options.errors ?? [] });
    },
    get: (id: string) => {
      const status = options.statuses?.[id];
      if (!status) {
        return Promise.reject(new Error("instance.not_found"));
      }
      return Promise.resolve({
        status: () => Promise.resolve({ status }),
        terminate: () => {
          terminated.push(id);
          return Promise.resolve();
        },
      });
    },
  };
  return { binding: binding as unknown as Workflow, created, terminated };
};

describe("dispatchItems for a backend vault", () => {
  it.live("starts runs that call back the vault", () =>
    Effect.gen(function* () {
      const cards = fakeWorkflow();
      const result = yield* dispatchItems(
        { CARD_PROCESSING: cards.binding },
        [
          {
            id: "card-abc-2",
            params: { cardId: "abc", rev: 2 },
            type: "workflow",
            workflow: "card-processing",
          },
        ],
        VAULT
      );
      expect(result.results).toEqual([{ index: 0, ok: true }]);
      expect(cards.created).toEqual([
        {
          id: "card-abc-2",
          params: { cardId: "abc", rev: 2, vault: "teak_user_1" },
        },
      ]);
    })
  );
});

describe("dispatchItems analytics events", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const posthog = (statuses: number[] = []) => {
    const requests: Array<{ body: unknown; url: string }> = [];
    globalThis.fetch = ((url: string, init: RequestInit) => {
      requests.push({ body: JSON.parse(String(init.body)), url });
      return Promise.resolve(
        new Response("{}", { status: statuses.shift() ?? 200 })
      );
    }) as unknown as typeof fetch;
    return requests;
  };

  const signedUp = {
    appVersion: "abc123def456",
    distinctId: "teak_u1",
    event: "user_signed_up",
    properties: { source: "auth", surface: "backend" },
    set: { email: "a@example.com", plan: "free" },
    timestamp: "2026-10-19T10:00:00.000Z",
    type: "analytics-event",
    uuid: "0b0f6d2e-55d3-4c3f-9a51-3a0e4f2d8c11",
  };

  it.live("sends a dispatch's events to PostHog under their own ids", () =>
    Effect.gen(function* () {
      const requests = posthog();
      yield* dispatchItems(
        { POSTHOG_PROJECT_TOKEN: "phc_test" },
        yield* parseDispatchItems([signedUp]),
        VAULT
      );
      expect(requests).toMatchObject([
        {
          body: { batch: [{ distinct_id: "teak_u1", uuid: signedUp.uuid }] },
          url: "https://us.i.posthog.com/batch/",
        },
      ]);
    })
  );

  it.live("starts a card's run while PostHog has yet to answer", () =>
    Effect.gen(function* () {
      const answered = yield* Deferred.make<void>();
      globalThis.fetch = (() =>
        Effect.runPromise(
          Deferred.await(answered).pipe(Effect.as(new Response("{}")))
        )) as unknown as typeof fetch;
      const cards = fakeWorkflow();
      const sending = yield* Effect.forkChild(
        dispatchItems(
          { CARD_PROCESSING: cards.binding, POSTHOG_PROJECT_TOKEN: "phc_test" },
          yield* parseDispatchItems([
            signedUp,
            {
              id: "card-abc-1",
              params: { cardId: "abc", rev: 1 },
              type: "workflow",
              workflow: "card-processing",
            },
          ]),
          VAULT
        )
      );
      yield* until(() => cards.created.length > 0);
      expect(cards.created.map(({ id }) => id)).toEqual(["card-abc-1"]);

      yield* Deferred.succeed(answered, undefined);
      expect((yield* Fiber.join(sending)).results).toEqual([
        { index: 0, ok: true },
        { index: 1, ok: true },
      ]);
    })
  );

  it.live("still delivers the events when starting the runs blows up", () =>
    Effect.gen(function* () {
      const answered = yield* Deferred.make<void>();
      let delivered = false;
      globalThis.fetch = (() =>
        Effect.runPromise(
          Deferred.await(answered).pipe(
            Effect.map(() => {
              delivered = true;
              return new Response("{}");
            })
          )
        )) as unknown as typeof fetch;
      let tried = false;
      const broken = {
        createBatch: () => {
          tried = true;
          return Promise.resolve(undefined);
        },
      } as unknown as Workflow;
      const sending = yield* Effect.forkChild(
        Effect.exit(
          dispatchItems(
            { CARD_PROCESSING: broken, POSTHOG_PROJECT_TOKEN: "phc_test" },
            yield* parseDispatchItems([
              signedUp,
              {
                id: "card-abc-1",
                params: { cardId: "abc", rev: 1 },
                type: "workflow",
                workflow: "card-processing",
              },
            ]),
            VAULT
          )
        )
      );
      yield* until(() => tried);
      expect(sending.pollUnsafe()).toBeUndefined();
      yield* Deferred.succeed(answered, undefined);
      expect(Exit.isFailure(yield* Fiber.join(sending))).toBe(true);
      expect(delivered).toBe(true);
    })
  );

  it.live("refuses malformed events and sends none of them", () =>
    Effect.gen(function* () {
      const requests = posthog();
      const result = yield* dispatchItems(
        { POSTHOG_PROJECT_TOKEN: "phc_test" },
        yield* parseDispatchItems([
          { ...signedUp, uuid: "not-a-uuid" },
          { ...signedUp, event: "$exception" },
        ]),
        VAULT
      );
      expect(result.results.map((entry) => entry.error)).toEqual(
        Array.from({ length: 2 }, () => "invalid_item")
      );
      expect(requests).toEqual([]);
    })
  );
});
