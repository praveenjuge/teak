import { seedDevPack } from "@teak/scripts/lib/local-backend";
import { readStackState } from "@teak/scripts/lib/stack-state";
import { Effect, flow } from "effect";
import { Emulator } from "../effect/emulator";
import { runSpec } from "../effect/suite";

const ROOT = new URL("../../../../", import.meta.url).pathname;

/**
 * Adds a dev seed pack (apps/core-worker/src/backend/devSeed) to an E2E account
 * through the local teak-api's `POST /internal/dev/seed`. The account must
 * have signed in once, so its vault exists.
 */
const seed = Effect.fn("seedScenario")(function* (
  email: string,
  scenario: string,
  options: { origin?: string } = {}
) {
  const emulator = yield* Emulator;
  const user = yield* emulator.findUser(email);
  if (!user) {
    throw new Error(`No emulator user for ${email}`);
  }
  const apiOrigin = readStackState(ROOT)?.urls.apiOrigin;
  if (!apiOrigin) {
    throw new Error("No local stack is running for this checkout.");
  }
  yield* Effect.promise(() =>
    seedDevPack(apiOrigin, {
      pack: scenario,
      workosUserId: user.id,
      ...options,
    })
  );
});
export const seedScenario = flow(seed, runSpec);
