import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { apiFetch } from "../helpers/api";
import { apiStatus, clientFor, createAccount } from "../helpers/app";
import { findEmulatorUser, waitForEmailedEvent } from "../helpers/emulator";
import { expect, test } from "../helpers/test";

test(
  "new WorkOS users get isolated Teak vaults and API keys",
  {
    timeout: 240_000,
  },
  ({ app, browser, screen }) =>
    runSpec(
      Effect.gen(function* () {
        const surface = { browser, screen };
        const first = yield* createAccount(surface, "primary", {
          emailVerified: false,
          keyFromSettings: true,
        });
        yield* waitForEmailedEvent("email_verification.created", first.email);
        expect(yield* findEmulatorUser(first.email)).toMatchObject({
          email_verified: true,
        });
        const firstKey = first.apiKey ?? "";
        expect(yield* apiStatus(firstKey)).toBe(200);

        yield* Effect.promise(() => app.clearState());
        const second = yield* createAccount(surface, "isolated");
        const secondKey = second.apiKey ?? "";
        expect(yield* apiStatus(secondKey)).toBe(200);

        const marker = `signup-isolation-${Date.now()}`;
        const { cardId } = yield* Effect.promise(() =>
          clientFor(firstKey).cards.create({
            content: marker,
            source: "e2e",
          })
        );
        yield* Effect.promise(() =>
          expect
            .poll(
              () =>
                runSpec(
                  Effect.promise(() =>
                    clientFor(firstKey).cards.search({ query: marker })
                  ).pipe(
                    Effect.map((value) =>
                      value.items.some((card) => card.id === cardId)
                    )
                  )
                ),
              { timeout: 30_000, interval: 1000 }
            )
            .toBe(true)
        );
        expect((yield* apiFetch(`/v1/cards/${cardId}`, secondKey)).status).toBe(
          404
        );
        expect(
          (yield* Effect.promise(() =>
            clientFor(secondKey).cards.search({ query: marker })
          )).items
        ).toEqual([]);
      })
    )
);
