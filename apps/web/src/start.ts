import { isNotFound, isRedirect } from "@tanstack/react-router";
import {
  createCsrfMiddleware,
  createMiddleware,
  createStart,
} from "@tanstack/react-start";
import { getCookie, getRequest } from "@tanstack/react-start/server";
import { SESSION_HINT_COOKIE } from "@teak/shared/sessionHint";
import { authkitMiddleware } from "@workos/authkit-tanstack-react-start";
import { Cause, Effect, Predicate, Result } from "effect";
import { reportServerError } from "@/server/errorReport";
import { runWeb } from "@/server/runtime";
import { currentTimings, type ServerTimings } from "@/server/serverTiming";
import {
  sessionHintHeaders,
  signInGuard,
  signInUnavailable,
} from "@/server/session";
import { configureWorkos } from "@/server/workos";

const csrfMiddleware = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === "serverFn",
});

const workosSetupMiddleware = createMiddleware().server(
  ({ request, next }) => signInGuard(request) ?? next()
);

// TanStack may return an immediate response or suspend the middleware chain.
const continueRequest = <A>(next: () => A | Promise<A>) =>
  Effect.suspend(() => {
    const result = Result.try(next);
    if (Result.isFailure(result)) {
      return Effect.fail(new Cause.UnknownError(result.failure));
    }
    const value = result.success;
    return Predicate.isPromiseLike(value)
      ? Effect.tryPromise(() => value)
      : Effect.succeed(value);
  });

// A session AuthKit can't read or refresh (WorkOS down, say) answers 503, as
// before, not a crash. Only failures before the request gets past AuthKit
// count; anything later is the page's own error.
const authkitFailureMiddleware = createMiddleware().server(({ next }) => {
  const progress: { pastAuthKit: boolean } = { pastAuthKit: false };
  return runWeb(
    continueRequest(() =>
      next({ context: { authkitProgress: progress } })
    ).pipe(
      Effect.catch(({ cause }) =>
        progress.pastAuthKit || cause instanceof Response
          ? Effect.die(cause)
          : Effect.succeed(signInUnavailable())
      )
    )
  );
});

// AuthKit's middleware puts the request's auth on the context; its type
// doesn't flow through a composed middleware, so it's read through this.
type AuthContext =
  | {
      auth?: () => { user: unknown };
      authkitProgress?: { pastAuthKit: boolean };
      timings?: ServerTimings;
    }
  | undefined;

// Keeps the readable session hint in line with the session on every
// response. AuthKit wraps this and adds its refreshed session cookie.
const sessionMiddleware = createMiddleware()
  .middleware([
    workosSetupMiddleware,
    authkitFailureMiddleware,
    authkitMiddleware(),
  ])
  .server(({ context, next }) =>
    runWeb(
      Effect.gen(function* () {
        // AuthKit has read (or refreshed) the session by now.
        const timings = (context as AuthContext)?.timings ?? currentTimings();
        timings?.since("auth", "start");
        timings?.mark("authed");
        const progress = (context as AuthContext)?.authkitProgress;
        if (progress) {
          progress.pastAuthKit = true;
        }
        const result = yield* continueRequest(() => next()).pipe(
          Effect.catch(({ cause }) => Effect.die(cause))
        );
        const hints = sessionHintHeaders(
          getCookie(SESSION_HINT_COOKIE),
          configureWorkos().origin,
          Boolean((context as AuthContext)?.auth?.().user)
        );
        if (hints.length === 0) {
          return result;
        }
        const response = new Response(result.response.body, result.response);
        for (const hint of hints) {
          response.headers.append("Set-Cookie", hint);
        }
        return { ...result, response };
      })
    )
  );

const isNavigationAnswer = (error: unknown): boolean =>
  isRedirect(error) || isNotFound(error);

// Start answers a server function that throws with an error response, so
// the error never reaches server.ts; it is reported here instead. Redirects
// and not-founds are answers, not failures.
const functionErrorMiddleware = createMiddleware({ type: "function" }).server(
  ({ next }) =>
    runWeb(
      Effect.tryPromise(() => next()).pipe(
        Effect.catch(({ cause }) => {
          if (!isNavigationAnswer(cause)) {
            reportServerError(cause, getRequest());
          }
          return Effect.die(cause);
        })
      )
    )
);

export const startInstance = createStart(() => ({
  requestMiddleware: [csrfMiddleware, sessionMiddleware],
  functionMiddleware: [functionErrorMiddleware],
}));
