import {
  V1Bearer,
  type V1CallAnswer,
  type V1CallInput,
} from "@teak/api/client";
import { Effect, type Scope } from "effect";
import { as, V1 } from "./v1";

// Cards a spec makes are a resource of its scope: when the spec ends, pass
// or fail, each one goes to Trash and is then deleted for good, so nothing
// a spec saved is left behind (the prod checks rely on it). A card the spec
// already deleted is fine.

/** Moves the card to Trash, then deletes it for good, ignoring "gone". */
export const purgeCard = Effect.fn("purgeCard")(function* (cardId: string) {
  const v1 = yield* V1;
  const path = `/v1/cards/${encodeURIComponent(cardId)}`;
  const trashed = yield* v1.send("DELETE", path);
  if (trashed.status >= 400 && trashed.status !== 404) {
    yield* Effect.logWarning(
      `couldn't move card ${cardId} to Trash: ${trashed.status}`
    );
  }
  const purged = yield* v1.send("DELETE", `${path}?permanent=true`);
  if (purged.status >= 400 && purged.status !== 404) {
    yield* Effect.logWarning(
      `couldn't delete card ${cardId}: ${purged.status}`
    );
  }
});

/**
 * Removes the card when the scope closes, as the caller now: for a card
 * made some other way (the web app, the CLI, bulk create).
 */
export const cleanUpCard = (
  cardId: string
): Effect.Effect<void, never, V1 | Scope.Scope> =>
  Effect.gen(function* () {
    const credential = yield* V1Bearer;
    const v1 = yield* V1;
    yield* Effect.addFinalizer(() =>
      purgeCard(cardId).pipe(
        Effect.provideService(V1, v1),
        credential ? as(credential) : (effect) => effect,
        Effect.catchCause((cause) =>
          Effect.logWarning(`cleaning up card ${cardId} failed`, cause)
        )
      )
    );
  });

/**
 * A card made with `createCard`, removed when the scope closes: the
 * contract's answer.
 */
export const scopedCard = (
  input: V1CallInput<"createCard">
): Effect.Effect<V1CallAnswer<"createCard">, never, V1 | Scope.Scope> =>
  Effect.gen(function* () {
    const v1 = yield* V1;
    const created = yield* v1.call("createCard", input).pipe(Effect.orDie);
    yield* cleanUpCard(created.cardId);
    return created;
  });
