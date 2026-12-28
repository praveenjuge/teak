import { env } from "cloudflare:workers";
import { Effect } from "effect";
import { setWorkerTransport } from "@/lib/appApi";
import { currentSession } from "./requestSession";
import { timed } from "./serverTiming";

/**
 * Points the app API at the backend for this Worker's server renders: each read
 * goes over the `BACKEND` service binding, signed in with the visitor's
 * session, and adds an `api` entry to the page's `Server-Timing`.
 */
export const readV1ThroughBackendWorker = () =>
  setWorkerTransport({
    fetch: (request) =>
      Effect.runPromise(
        Effect.promise((): Promise<Response> =>
          env.BACKEND.fetch(request)
        ).pipe(timed("api", new URL(request.url).pathname))
      ),
    token: () =>
      Effect.runPromise(
        Effect.map(currentSession, ({ accessToken }) => accessToken)
      ),
  });
