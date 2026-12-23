import {
  type AuthResult,
  CookieSessionStorage,
  createAuthService,
  type HeadersBag,
  selectStalePKCEVerifierCookieNames,
  TokenRefreshError,
} from "@workos/authkit-session";
import { OauthException } from "@workos-inc/node";
import { Data, Effect } from "effect";
import { Cookies } from "effect/http";
import { currentRequest } from "./requestContext";

/**
 * The signed-in session of one request, over WorkOS's framework-free
 * `@workos/authkit-session`. `server.ts` opens it before the app runs and
 * puts it on the request's context; whatever the app does with it (a renewed
 * token, a sign-in it starts, signing out) leaves `Set-Cookie` headers in
 * `cookies`, which `server.ts` sends with the response.
 */

const cookiesOf = (request: Request) =>
  Cookies.parseHeader(request.headers.get("cookie") ?? "");

class RequestCookies extends CookieSessionStorage<Request, Response> {
  getCookie(request: Request, name: string) {
    return Effect.runPromise(
      Effect.sync(() => cookiesOf(request)[name] ?? null)
    );
  }
}

/** Reads its settings on first use, after `configureWorkos` checked them. */
export const authkit = createAuthService<Request, Response>({
  sessionStorageFactory: (config) => new RequestCookies(config),
});

/** Every `Set-Cookie` in AuthKit's headers, each as its own value. */
export const setCookiesIn = (headers: HeadersBag | undefined): string[] =>
  Object.entries(headers ?? {}).flatMap(([name, value]) =>
    name.toLowerCase() === "set-cookie" ? value : []
  );

export class RequestSession {
  auth: AuthResult;
  /** `Set-Cookie` values for the response, in the order they were made. */
  readonly cookies: string[] = [];
  readonly request: Request;
  /** Whether this request already got a new access token from WorkOS. */
  renewed = false;

  constructor(request: Request, auth: AuthResult = { user: null }) {
    this.request = request;
    this.auth = auth;
  }

  /** The visitor's access token, or null when signed out. */
  get accessToken(): string | null {
    return this.auth.user ? this.auth.accessToken : null;
  }
}

const saveRenewed = Effect.fnUntraced(function* (
  session: RequestSession,
  auth: AuthResult,
  sealed: string
) {
  const { headers } = yield* Effect.tryPromise(() =>
    authkit.saveSession(undefined, sealed)
  );
  session.auth = auth;
  session.renewed = true;
  session.cookies.push(...setCookiesIn(headers));
});

/**
 * Opens the request's session cookie. An expired access token is renewed
 * with WorkOS here; a cookie that can't be read or renewed reads as signed
 * out.
 */
export const openSession = Effect.fn("web.openSession")(function* (
  request: Request
) {
  const session = new RequestSession(request);
  const { auth, refreshedSessionData } = yield* Effect.tryPromise(() =>
    authkit.withAuth(request)
  );
  if (refreshedSessionData) {
    yield* saveRenewed(session, auth, refreshedSessionData);
  } else {
    session.auth = auth;
  }
  return session;
});

/**
 * Whether WorkOS refused the refresh token for good, because the session was
 * ended elsewhere (signed out from another device, revoked) or ran out.
 * Asking again never helps; every other failure may pass.
 */
const isSessionOver = (error: unknown): boolean =>
  error instanceof TokenRefreshError &&
  error.cause instanceof OauthException &&
  error.cause.error === "invalid_grant";

/**
 * A new access token from WorkOS, or null when signed out or the session is
 * over. A request whose expired token was already renewed as it came in keeps
 * that one. The cookie of a session that's over stays: another tab may have
 * replaced it already, and signing in again (`renew`) passes it by.
 */
export const renewSession = Effect.fn("web.renewSession")(function* (
  session: RequestSession
) {
  const { auth } = session;
  if (auth.user && !session.renewed) {
    const { accessToken, impersonator, refreshToken, user } = auth;
    return yield* Effect.tryPromise(() =>
      authkit.refreshSession({ accessToken, impersonator, refreshToken, user })
    ).pipe(
      Effect.flatMap((renewed) =>
        saveRenewed(session, renewed.auth, renewed.encryptedSession)
      ),
      Effect.map(() => session.accessToken),
      Effect.catchIf(
        ({ cause }) => isSessionOver(cause),
        () => Effect.succeed(null)
      )
    );
  }
  return session.accessToken;
});

export interface SignInRequest {
  /** 0 asks for credentials even when AuthKit still knows the person. */
  maxAge?: number;
  redirectUri: string;
  /** Where the callback sends the browser, /app included. */
  returnPathname: string;
  screen: "sign-in" | "sign-up";
}

/**
 * Hosted AuthKit's URL for a new sign-in, bound to this browser by a
 * short-lived PKCE cookie. Sign-ins started and left behind pile those up,
 * so past a few the older ones are cleared.
 */
export const beginSignIn = Effect.fn("web.beginSignIn")(function* (
  session: RequestSession,
  { screen, ...options }: SignInRequest
) {
  const started = yield* Effect.tryPromise(() =>
    authkit.createAuthorization(undefined, { ...options, screenHint: screen })
  );
  session.cookies.push(...setCookiesIn(started.headers));
  const stale = selectStalePKCEVerifierCookieNames(
    Object.keys(cookiesOf(session.request)),
    { keep: started.cookieName }
  );
  yield* Effect.forEach(
    stale,
    (cookieName) =>
      Effect.tryPromise(() =>
        authkit.clearPendingVerifierByName(undefined, {
          cookieName,
          redirectUri: options.redirectUri,
        })
      ).pipe(
        Effect.tap(({ headers }) =>
          Effect.sync(() => session.cookies.push(...setCookiesIn(headers)))
        ),
        // Clearing is tidying up: what stays expires in 10 minutes.
        Effect.ignore
      ),
    { discard: true }
  );
  return started.url;
});

/**
 * Clears the session cookie and answers where the browser ends the WorkOS
 * session: its logout URL, or `returnTo` when already signed out.
 */
export const endSession = Effect.fn("web.endSession")(function* (
  session: RequestSession,
  returnTo: string
) {
  const { auth } = session;
  if (!auth.user) {
    return returnTo;
  }
  const { headers, logoutUrl } = yield* Effect.tryPromise(() =>
    authkit.signOut(auth.sessionId, { returnTo })
  );
  session.auth = { user: null };
  session.cookies.push(...setCookiesIn(headers));
  return logoutUrl;
});

/** The app's API was read by code that runs outside a request. */
class NoRequestSession extends Data.TaggedError("NoRequestSession") {
  override readonly message = "No session: this code runs outside a request";
}

/** This request's session (`server.ts` opened it). */
export const currentSession = Effect.suspend(() => {
  const session = currentRequest()?.session;
  return session
    ? Effect.succeed(session)
    : Effect.fail(new NoRequestSession());
});
