import { env } from "cloudflare:workers";
import { getAuth } from "@workos/authkit-tanstack-react-start";
import { Effect } from "effect";
import { setWorkerTransport } from "@/lib/appApi";
import { timed } from "./serverTiming";

/**
 * Points the app API (`lib/appApi.ts`) at the Core Worker for this Worker's
 * server renders: each read goes over the `BACKEND` service binding,
 * which serves the API's public URL without leaving Cloudflare, and is
 * signed in with the visitor's session (AuthKit's middleware put it on the
 * request; it refreshes an expired token itself). Each read adds an `api`
 * entry to the page's `Server-Timing`.
 */
export const readV1ThroughCoreWorker = () =>
  setWorkerTransport({
    fetch: (request) =>
      Effect.runPromise(
        Effect.promise(
          (): Promise<Response> => env.BACKEND.fetch(request)
        ).pipe(timed("api", new URL(request.url).pathname))
      ),
    token: () =>
      Effect.runPromise(
        Effect.map(
          Effect.promise(() => getAuth()),
          (auth) => (auth.user ? auth.accessToken : null)
        )
      ),
  });
