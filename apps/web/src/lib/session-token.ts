import { Effect } from "effect";
import { onlineRetry } from "./onlineRetry";

const REFUSALS_BEFORE_SIGN_OUT = 3;

// A network outage says nothing about the session. Only repeated answers
// from AuthKit can tell us to stop asking and show sign-in.
export const fetchSessionToken = (load: () => Promise<string | undefined>) =>
  Effect.suspend(() => {
    let refusals = 0;
    return Effect.tryPromise({
      try: () => load(),
      catch: (error) =>
        error instanceof TypeError
          ? ("offline" as const)
          : ("refused" as const),
    }).pipe(
      Effect.retry({
        schedule: onlineRetry,
        while: (reason) =>
          reason === "offline" || ++refusals < REFUSALS_BEFORE_SIGN_OUT,
      }),
      Effect.map((token) => token ?? null),
      Effect.orElseSucceed(() => null)
    );
  });

// AuthKit may already have a replacement, in which case refreshing again
// would rotate it unnecessarily.
export function newerSessionToken(
  held: string | null,
  getAccessToken: () => Promise<string | undefined>,
  refresh: () => Promise<string | undefined>
): Promise<string | undefined> {
  return Effect.runPromise(
    Effect.gen(function* () {
      const token = yield* Effect.promise(() => getAccessToken());
      return token && token !== held
        ? token
        : yield* Effect.promise(() => refresh());
    })
  );
}
