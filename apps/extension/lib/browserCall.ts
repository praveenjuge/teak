import { Data, Effect } from "effect";

/** A browser extension API call that failed or threw. */
export class BrowserApiFailed extends Data.TaggedError("BrowserApiFailed")<{
  readonly api: string;
  readonly cause: unknown;
}> {}

/**
 * One `browser.*` call as an Effect: a rejection, or a throw before the
 * promise exists, fails with `BrowserApiFailed` naming the API.
 */
export const browserCall = <A>(
  api: string,
  call: () => Promise<A> | A
): Effect.Effect<A, BrowserApiFailed> =>
  Effect.try({
    try: call,
    catch: (cause) => new BrowserApiFailed({ api, cause }),
  }).pipe(
    Effect.flatMap((result) =>
      result instanceof Promise
        ? Effect.tryPromise({
            try: () => result,
            catch: (cause) => new BrowserApiFailed({ api, cause }),
          })
        : Effect.succeed(result)
    )
  );

/** Reads one key from a storage area, `undefined` when it isn't set. */
export const readStored = (
  area: { get: (key: string) => Promise<Record<string, unknown>> },
  key: string
): Effect.Effect<unknown, BrowserApiFailed> =>
  Effect.map(
    browserCall("storage.get", () => area.get(key)),
    (items) => items[key]
  );

/**
 * Posts to a port that may have closed meanwhile: a closed port throws, and
 * its disconnect handler already tidies up, so the throw is dropped.
 */
export const postQuietly = (
  port: { postMessage: (message: unknown) => void } | undefined,
  message: unknown
): void =>
  Effect.runSync(Effect.ignore(Effect.try(() => port?.postMessage(message))));
