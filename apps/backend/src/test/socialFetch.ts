import { readFileSync } from "node:fs";
import { Cause, Effect } from "effect";
import { tryCall } from "../boundary/call";
import type { RemoteFetchDeps } from "../workflows/cardProcessing/remote/common";

export const PUBLIC_ADDRESS = "93.184.216.34";

export const jsonResponse = (body: unknown, init?: ResponseInit) =>
  new Response(JSON.stringify(body), {
    status: 200,
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  });

export const socialFixture = <T = any>(name: string): T =>
  JSON.parse(
    readFileSync(
      new URL(
        `../workflows/cardProcessing/social/fixtures/${name}`,
        import.meta.url
      ),
      "utf8"
    )
  );

export const socialFetch = (
  route: (
    url: string,
    init: RequestInit
  ) => Response | Promise<Response> | undefined,
  { addresses = [PUBLIC_ADDRESS] }: { addresses?: string[] } = {}
) => {
  const requests: string[] = [];
  const deps: RemoteFetchDeps = {
    resolveDns: () => Effect.runPromise(Effect.sync(() => addresses)),
    pinnedFetch: (url, _addresses, init) =>
      Effect.runPromise(
        Effect.gen(function* () {
          requests.push(url);
          return (
            (yield* tryCall({
              try: () => route(url, init),
              catch: (cause) => new Cause.UnknownError(cause),
            }).pipe(Effect.catch((error) => Effect.die(error.cause)))) ??
            new Response("Not found", { status: 404 })
          );
        })
      ),
  };
  return { deps, requests };
};

export const hangUntilAborted = (init: RequestInit) =>
  Effect.runPromise(
    Effect.callback<Response>((resume) => {
      const signal = init.signal;
      if (!signal) {
        return;
      }
      const abort = () =>
        resume(Effect.die(signal.reason ?? new Error("aborted")));
      if (signal.aborted) {
        abort();
        return;
      }
      signal.addEventListener("abort", abort, { once: true });
      return Effect.sync(() => signal.removeEventListener("abort", abort));
    })
  );
