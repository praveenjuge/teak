import { RATE_LIMIT_CONFIG } from "@teak/shared/service/rateLimits";
import { Effect } from "effect";
import { effectTest, runSpec } from "../effect/suite";
import { apiFetch } from "../helpers/api";
import { createAccount, deleteAccountViaUi } from "../helpers/app";
import { expect } from "../helpers/test";

const CARD_CREATION_SUPPORTED_CONCURRENCY = 8;

effectTest(
  "parallel card operations stay coherent under contention",
  {
    timeout: 240_000,
  },
  ({ browser, screen }) =>
    Effect.gen(function* () {
      const surface = { browser, screen };
      const account = yield* createAccount(surface, "occ-concurrency");
      const apiKey = account.apiKey!;
      const marker = `occ-concurrency-${Date.now()}`;
      const creates = yield* Effect.forEach(
        Array.from({ length: 8 }, (_, index) => index),
        (index) =>
          apiFetch("/v1/cards", apiKey, {
            body: JSON.stringify({
              content: `${marker} create-${index}`,
              tags: ["occ-concurrency"],
            }),
            method: "POST",
          }),
        { concurrency: "unbounded" }
      );
      expect(
        yield* Effect.forEach(
          creates,
          (response) =>
            Effect.gen(function* () {
              return {
                body: response.ok
                  ? undefined
                  : yield* Effect.promise(() => response.text()),
                status: response.status,
              };
            }),
          { concurrency: "unbounded" }
        )
      ).toEqual(
        Array.from({ length: creates.length }, () => ({
          body: undefined,
          status: 200,
        }))
      );
      const created = yield* Effect.forEach(
        creates,
        (response) => Effect.promise(() => response.json()),
        { concurrency: "unbounded" }
      );
      const cardIds = created.map((payload) => payload.cardId as string);

      const target = cardIds[0];
      const [patched, favorited, bulk] = yield* Effect.all(
        [
          apiFetch(`/v1/cards/${target}`, apiKey, {
            body: JSON.stringify({ notes: `${marker} user-write` }),
            method: "PATCH",
          }),
          apiFetch(`/v1/cards/${target}/favorite`, apiKey, {
            body: JSON.stringify({ isFavorited: true }),
            method: "PATCH",
          }),
          apiFetch("/v1/cards/bulk", apiKey, {
            body: JSON.stringify({
              items: cardIds.slice(1, 4).map((cardId) => ({
                cardId,
                notes: `${marker} bulk-write`,
              })),
              operation: "update",
            }),
            method: "POST",
          }),
        ],
        { concurrency: "unbounded" }
      );
      expect([patched.status, favorited.status, bulk.status]).toEqual([
        200, 200, 200,
      ]);

      yield* Effect.promise(() =>
        expect
          .poll(
            () =>
              runSpec(
                Effect.gen(function* () {
                  const response = yield* apiFetch(
                    "/v1/cards?include=processing&limit=100",
                    apiKey
                  );
                  if (!response.ok) {
                    return "request-failed";
                  }
                  const payload = yield* Effect.promise(() => response.json());
                  const targetCard = payload.items?.find(
                    (card: { id?: string }) => card.id === target
                  );
                  const status =
                    targetCard?.processingStatus?.renderables?.status;
                  return status ?? "missing";
                })
              ),
            { interval: 1000, timeout: 30_000 }
          )
          .toBe("completed")
      );

      const finalTarget = yield* apiFetch(`/v1/cards/${target}`, apiKey);
      expect(finalTarget.status).toBe(200);
      expect(yield* Effect.promise(() => finalTarget.json())).toMatchObject({
        isFavorited: true,
        notes: `${marker} user-write`,
      });

      yield* Effect.promise(() =>
        expect
          .poll(
            () =>
              runSpec(
                Effect.gen(function* () {
                  const response = yield* apiFetch(
                    `/v1/cards?q=${encodeURIComponent(marker)}`,
                    apiKey
                  );
                  if (!response.ok) {
                    return 0;
                  }
                  return (
                    (yield* Effect.promise(() => response.json())).items ?? []
                  ).length;
                })
              ),
            { interval: 500, timeout: 5000 }
          )
          .toBeGreaterThanOrEqual(8)
      );

      const deletions = yield* Effect.forEach(
        cardIds.slice(4),
        (cardId) =>
          apiFetch(`/v1/cards/${cardId}`, apiKey, { method: "DELETE" }),
        { concurrency: "unbounded" }
      );
      expect(deletions.every((response) => response.status === 204)).toBe(true);

      const rateChecks: Response[] = [];
      const maxRateChecks = 4 * RATE_LIMIT_CONFIG.cardCreation.capacity;
      const refused = () =>
        rateChecks.some((response) => response.status === 429);
      for (
        let offset = 0;
        offset < maxRateChecks && !refused();
        offset += CARD_CREATION_SUPPORTED_CONCURRENCY
      ) {
        const batch = yield* Effect.forEach(
          Array.from(
            { length: CARD_CREATION_SUPPORTED_CONCURRENCY },
            (_, batchIndex) => offset + batchIndex
          ),
          (index) =>
            apiFetch("/v1/cards", apiKey, {
              body: JSON.stringify({ content: `${marker} rate-${index}` }),
              method: "POST",
            }),
          { concurrency: "unbounded" }
        );
        rateChecks.push(...batch);
      }
      expect(refused()).toBe(true);
      expect(rateChecks.every((response) => response.status !== 500)).toBe(
        true
      );
      yield* deleteAccountViaUi(surface, account);
    })
);
