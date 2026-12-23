import { Effect } from "effect";

type FetchImpl = (
  input: string | URL | Request,
  init?: RequestInit
) => Promise<Response>;

// Bun's `typeof fetch` also requires `preconnect`.
export const asFetch = <Impl extends FetchImpl>(
  impl: Impl
): Impl & typeof fetch =>
  Object.assign(impl, { preconnect: () => undefined }) as Impl & typeof fetch;

/** A backend for `setWorkerTransport` whose answers are Effects. */
export const workerTransport = (
  answer: (request: Request) => Effect.Effect<Response>
) => ({
  fetch: (request: Request) =>
    Effect.runPromise(Effect.suspend(() => answer(request))),
  token: () => Promise.resolve("session-token"),
});
