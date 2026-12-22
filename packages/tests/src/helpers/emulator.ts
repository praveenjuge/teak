import { Effect } from "effect";
import { type EmailedEvent, Emulator } from "../effect/emulator";

// The Effect harness's `Emulator` (src/effect/emulator.ts) as one call each,
// for specs that use it once or twice.

export type { EmulatorUser } from "../effect/emulator";

const emulator = <A, E, R>(
  use: (service: Emulator["Service"]) => Effect.Effect<A, E, R>
) => Effect.flatMap(Emulator, use);

export const createEmulatorUser = (options: {
  email: string;
  emailVerified: boolean;
  password: string;
}) => emulator((e) => e.createUser(options));

export const findEmulatorUser = (email: string) =>
  emulator((e) => e.findUser(email));

// Codes WorkOS would email are recorded as events.
export const waitForEmailedEvent = <T extends { email: string }>(
  event: EmailedEvent,
  email: string
) =>
  emulator((e) => e.emailed(event, email)).pipe(
    Effect.map((found) => found as unknown as T)
  );

export const resetPasswordThroughEmail = (email: string, password: string) =>
  emulator((e) => e.resetPassword(email, password));

export const sessionTokenFor = (email: string, password: string) =>
  emulator((e) => e.sessionToken(email, password));
