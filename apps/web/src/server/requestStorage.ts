import { AsyncLocalStorage } from "node:async_hooks";
import { Effect } from "effect";
import { type RequestContext, readRequestFrom } from "./requestContext";

const storage = new AsyncLocalStorage<RequestContext>();
readRequestFrom(() => storage.getStore());

/** Runs `answer`, and all it starts, with `context` as `currentRequest()`. */
export const withRequest = <A, E, R>(
  context: RequestContext,
  answer: Effect.Effect<A, E, R>
): Effect.Effect<A, never, R> =>
  Effect.flatMap(Effect.context<R>(), (services) =>
    Effect.promise(() =>
      storage.run(context, () => Effect.runPromiseWith(services)(answer))
    )
  );
