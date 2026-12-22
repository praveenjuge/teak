import { redirect } from "@tanstack/react-router";
import type { PartialMessages, UiLocale } from "@teak/i18n";
import { Effect } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  type HttpClientError,
  HttpClientResponse,
} from "effect/http";
import { SESSION_PATH, signInPath } from "./authUrls";

export interface AppSession {
  /** Covers the page's first reads; `lib/accessToken.ts` renews it. */
  accessToken: string;
  locale: UiLocale;
  /**
   * The language's messages, left out for English: the app's code already
   * holds those (`englishMessages`), so the page doesn't carry ~80 KB of
   * them twice.
   */
  messages?: PartialMessages;
  sessionId: string;
  sidebar: { defaultOpen: boolean; defaultWidth: number };
  /** The person's WorkOS user id. */
  userId: string;
}

/** `GET /app/session`, answered by this build's own Worker. */
const readSession: Effect.Effect<
  AppSession | null,
  HttpClientError.HttpClientError
> = Effect.suspend(() =>
  HttpClient.get(SESSION_PATH).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap((response) => response.json),
    Effect.map((body) => body as unknown as AppSession | null),
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.Fetch, globalThis.fetch)
  )
);

/**
 * The session of the page at `path`. A page load reads it from the request
 * and, signed out, goes straight to hosted AuthKit with its PKCE cookie. A
 * navigation in the browser can't follow that cross-origin hop, so it goes
 * through /sign-in as a page load, since only the server answers it.
 */
export const loadAppSession = (path: string): Promise<AppSession> => {
  // Bun's tests set SSR too.
  if (import.meta.env.SSR && process.env.NODE_ENV !== "test") {
    return Effect.runPromise(loadOnServer(path));
  }
  return Effect.runPromise(
    readSession.pipe(
      Effect.map((session) => {
        if (!session) {
          throw redirect({
            href: signInPath({ next: path }),
            reloadDocument: true,
          });
        }
        return session;
      })
    )
  );
};

const loadOnServer = Effect.fnUntraced(function* (path: string) {
  const { currentSession } = yield* Effect.promise(
    () => import("@/server/requestSession")
  );
  const { pageSession, signInForPage } = yield* Effect.promise(
    () => import("@/server/pageSession")
  );
  const request = currentSession();
  const session = yield* pageSession(request);
  if (!session) {
    throw redirect({ href: yield* signInForPage(request, path) });
  }
  return session;
});
