import { env } from "cloudflare:workers";
import { Effect } from "effect";
import { setWorkerTransport } from "@/lib/appApi";
import { currentSession } from "./requestSession";
import { timed } from "./serverTiming";

/**
 * Points the app API (`lib/appApi.ts`) at the Core Worker for this Worker's
 * server renders: each read goes over the `BACKEND` service binding,
 * which serves the API's public URL without leaving Cloudflare, and is
 * signed in with the visitor's session (`server.ts` opened it, with
 * an expired token already renewed). Each read adds an `api`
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
        Effect.map(currentSession, ({ accessToken }) => accessToken)
      ),
  });
