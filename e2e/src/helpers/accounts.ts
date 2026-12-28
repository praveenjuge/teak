import { Effect, Fiber } from "effect";
import { openVault } from "../effect/account";
import { Emulator } from "../effect/emulator";
import type { V1 } from "../effect/v1";
import { sealedSession } from "./app";
import { E2E_PASSWORD, uniqueEmail } from "./env";

const newAccount = Effect.gen(function* () {
  const emulator = yield* Emulator;
  const email = uniqueEmail("web");
  yield* emulator.createUser({
    email,
    emailVerified: true,
    password: E2E_PASSWORD,
  });
  const { session } = yield* openVault(email);
  return { cookie: yield* sealedSession(email), email, session };
});

type ReadyAccount = Effect.Success<typeof newAccount>;

let next: Fiber.Fiber<ReadyAccount> | undefined;

/**
 * A signed-in account nobody has used. Each worker makes its next one while
 * a test runs, so a test gets a fresh library without waiting for a sign-up.
 */
export const readyAccount: Effect.Effect<ReadyAccount, never, Emulator | V1> =
  Effect.gen(function* () {
    const waiting = next;
    next = yield* Effect.forkDetach(newAccount);
    // One made badly in the background costs a fresh try, not the test.
    return waiting
      ? yield* Fiber.join(waiting).pipe(Effect.catchCause(() => newAccount))
      : yield* newAccount;
  });
