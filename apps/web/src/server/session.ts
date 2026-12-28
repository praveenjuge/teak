import { SESSION_HINT_COOKIE } from "@teak/shared/account/sessionHint";
import { Effect, Result } from "effect";
import { Cookies } from "effect/http";
import { serializeCookie } from "@/lib/cookie";
import { sessionHintCookies } from "@/lib/session-hint";
import { SHARE_ACTION_PATH } from "@/lib/share/sharedContent";
import { openSession, RequestSession } from "./requestSession";
import { configureWorkos } from "./workos";

/**
 * The `Set-Cookie` headers that bring the readable session hint (the
 * request's `hint` cookie value) in line with the session, none when they
 * already agree. teakvault.com reads the hint to show "Open Teak".
 */
export function sessionHintHeaders(
  hint: string | undefined,
  origin: string,
  signedIn: boolean
): string[] {
  const hinted = hint === "1";
  return hinted === signedIn
    ? []
    : sessionHintCookies(origin, signedIn).map(serializeCookie);
}

export const signInUnavailable = () =>
  new Response(
    "Sign-in is temporarily unavailable. Please reload to try again.",
    { status: 503, headers: { "Cache-Control": "no-store" } }
  );

// Routes that answer the same with or without a session, and that the share
// sheet may post to from outside a page. The manifest and the service worker
// are static files, so they never reach the Worker.
const PUBLIC_PATHS = new Set([SHARE_ACTION_PATH]);

/**
 * Checks sign-in is configured and that the request came to the app's own
 * origin, where its cookies and the WorkOS callback live. Returns the
 * response that refuses it, or null to go on.
 */
export const signInGuard = Effect.fnUntraced(function* (request: Request) {
  const url = new URL(request.url);
  // The session opens on every path, so public paths configure AuthKit too;
  // only the rest need it.
  const config = yield* Effect.result(configureWorkos);
  if (Result.isFailure(config)) {
    return PUBLIC_PATHS.has(url.pathname) ? null : signInUnavailable();
  }
  const { origin } = config.success;
  if (PUBLIC_PATHS.has(url.pathname)) {
    return null;
  }
  if (url.origin !== origin) {
    return new Response("Invalid sign-in origin.", { status: 400 });
  }
  return null;
});

/**
 * The response with the session's cookies. They go before the response's
 * own, so a page that sets the session itself (the sign-in callback, signing
 * out) has the last word.
 */
const withSessionCookies = Effect.fnUntraced(function* (
  response: Response,
  session: RequestSession
) {
  const hints = yield* Effect.map(configureWorkos, ({ origin }) =>
    sessionHintHeaders(
      Cookies.parseHeader(session.request.headers.get("cookie") ?? "")[
        SESSION_HINT_COOKIE
      ],
      origin,
      session.auth.user !== null
    )
  ).pipe(Effect.orElseSucceed((): string[] => []));
  const cookies = [...session.cookies, ...hints];
  if (cookies.length === 0) {
    return response;
  }
  const own = response.headers.getSetCookie();
  const answered = new Response(response.body, response);
  answered.headers.delete("Set-Cookie");
  for (const cookie of [...cookies, ...own]) {
    answered.headers.append("Set-Cookie", cookie);
  }
  return answered;
});

/**
 * Answers `request` with its session open: refuses it when sign-in can't
 * work here, and sends the session's cookies and hint with the response.
 */
export const withSession = <E, R>(
  request: Request,
  respond: (session: RequestSession) => Effect.Effect<Response, E, R>
): Effect.Effect<Response, E, R> =>
  Effect.gen(function* () {
    const refused = yield* signInGuard(request);
    if (refused) {
      return refused;
    }
    const session = yield* openSession(request).pipe(
      // Only a public path gets here without sign-in configured.
      Effect.orElseSucceed(() =>
        PUBLIC_PATHS.has(new URL(request.url).pathname)
          ? new RequestSession(request)
          : null
      )
    );
    if (!session) {
      return signInUnavailable();
    }
    return yield* withSessionCookies(yield* respond(session), session);
  });
