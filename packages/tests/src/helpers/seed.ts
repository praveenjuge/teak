import { seedDevPack } from "@teak/scripts/lib/local-backend";
import { readStackState } from "@teak/scripts/lib/stack-state";
import { Effect } from "effect";
import { Emulator } from "../effect/emulator";

const ROOT = new URL("../../../../", import.meta.url).pathname;

/**
 * Adds a dev seedScenario pack (apps/core-worker/src/backend/devSeed) to an E2E account
 * through the local teak-api's `POST /internal/dev/seedScenario`. The account must
 * have signed in once, so its vault exists.
 */
export const seedScenario = Effect.fn("seedScenario")(function* (
  email: string,
  scenario: string,
  options: { origin?: string } = {}
) {
  const emulator = yield* Emulator;
  const user = yield* emulator.findUser(email);
  if (!user) {
    return yield* Effect.die(new Error(`No emulator user for ${email}`));
  }
  const apiOrigin = readStackState(ROOT)?.urls.apiOrigin;
  if (!apiOrigin) {
    return yield* Effect.die(
      new Error("No local stack is running for this checkout.")
    );
  }
  yield* Effect.promise(() =>
    seedDevPack(apiOrigin, {
      pack: scenario,
      workosUserId: user.id,
      ...options,
    })
  );
});
