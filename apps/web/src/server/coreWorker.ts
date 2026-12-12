import { env } from "cloudflare:workers";
import { getAuth } from "@workos/authkit-tanstack-react-start";
import { Effect } from "effect";
import { setWorkerTransport } from "@/lib/appApi";

/**
 * Points the app API (`lib/appApi.ts`) at the Core Worker for this Worker's
 * server renders: each read goes over the `CORE_WORKER` service binding,
 * which serves the API's public URL without leaving Cloudflare, and is
 * signed in with the visitor's session (AuthKit's middleware put it on the
 * request; it refreshes an expired token itself).
 */
export const readV1ThroughCoreWorker = () =>
  setWorkerTransport({
    fetch: (request) => env.CORE_WORKER.fetch(request),
    token: () =>
      Effect.runPromise(
        Effect.map(
          Effect.promise(() => getAuth()),
          (auth) => (auth.user ? auth.accessToken : null)
        )
      ),
  });
