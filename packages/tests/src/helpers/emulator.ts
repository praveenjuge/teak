import { Effect } from "effect";
import {
  type EmailedEvent,
  Emulator,
  type EmulatorUser,
} from "../effect/emulator";
import { runSpec } from "../effect/suite";

// Promise forms of the Effect harness's `Emulator` (src/effect/emulator.ts)
// for specs that drive a browser step by step.

export type { EmulatorUser } from "../effect/emulator";

const emulator = <A>(
  use: (service: Emulator["Service"]) => Effect.Effect<A>
): Promise<A> =>
  runSpec(
    Effect.gen(function* () {
      return yield* use(yield* Emulator);
    })
  );

export const createEmulatorUser = (options: {
  email: string;
  emailVerified: boolean;
  password: string;
}): Promise<EmulatorUser> => emulator((e) => e.createUser(options));

export const findEmulatorUser = (email: string): Promise<EmulatorUser | null> =>
  emulator((e) => e.findUser(email));

// Codes WorkOS would email are recorded as events.
export const waitForEmailedEvent = <T extends { email: string }>(
  event: EmailedEvent,
  email: string
): Promise<T> =>
  emulator((e) => e.emailed(event, email)) as Promise<unknown> as Promise<T>;

export const resetPasswordThroughEmail = (email: string, password: string) =>
  emulator((e) => e.resetPassword(email, password));

export const sessionTokenFor = (email: string, password: string) =>
  emulator((e) => e.sessionToken(email, password));
