/**
 * Headless WorkOS AuthKit session against a web app, through WorkOS or the
 * local stack's emulator (`apiOrigin`).
 *
 * Creates a throwaway, already-verified WorkOS user with a random password,
 * signs in with the password grant, and seals the tokens into the session
 * cookie the web app's AuthKit SDK (@workos/authkit-tanstack-react-start)
 * reads (the SDK's own `sessionEncryption.sealData` with the web's
 * WORKOS_COOKIE_PASSWORD and ttl 0, cookie `wos-session`). Callers must
 * always run `cleanup()`, which deletes the WorkOS user. Nothing here logs emails, passwords, tokens, or cookies.
 */

import { randomBytes } from "node:crypto";
import { sessionEncryption } from "@workos/authkit-session";
import { type AuthenticationResponse, WorkOS } from "@workos-inc/node";
import { Data, Effect } from "effect";

/** AuthKit's default; Teak does not set WORKOS_COOKIE_NAME. */
export const WORKOS_SESSION_COOKIE_NAME = "wos-session";

/**
 * RFC 2606 reserves example.org, so no real person can own these addresses.
 * Not example.com: WorkOS's default test organization claims it and requires
 * SSO, which refuses password sign-in. The `e2e-` prefix marks the address as
 * a test account.
 */
export const TEST_SESSION_EMAIL_DOMAIN = "example.org";

export interface WorkosTestSessionOptions {
  account?: { email: string; password: string };
  apiKey: string;
  /** The WorkOS API to call; unset, api.workos.com. */
  apiOrigin?: string;
  clientId: string;
  cookiePassword: string;
  label?: string;
  redirectUri: string;
}

export interface WorkosTestSessionCookie {
  name: string;
  options: {
    httpOnly: true;
    maxAge: number;
    path: "/";
    sameSite: "lax";
    secure: boolean;
  };
  value: string;
}

export interface WorkosTestSession {
  cleanup: () => Promise<void>;
  cookie: WorkosTestSessionCookie;
  email: string;
  userId: string;
}

// AuthKit keeps the session cookie for 400 days (Chrome's maximum);
// the access and refresh tokens are what expire.
const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 400;

export const testSessionEmail = (label = "session"): string =>
  `e2e-${label}-${Date.now()}-${randomBytes(4).toString("hex")}@${TEST_SESSION_EMAIL_DOMAIN}`;

export const cookieHeader = (cookie: WorkosTestSessionCookie): string =>
  `${cookie.name}=${cookie.value}`;

/**
 * Error summary safe for CI logs: class name, HTTP status and an
 * identifier-shaped WorkOS error code only, never the message (which can
 * echo request values).
 */
export const describeWorkosError = (error: unknown): string => {
  if (!(error instanceof Error)) {
    return "unknown error";
  }
  const { status, code } = error as { code?: unknown; status?: unknown };
  const parts = [/^[A-Za-z]{1,64}$/.test(error.name) ? error.name : "Error"];
  if (typeof status === "number") {
    parts.push(String(status));
  }
  if (typeof code === "string" && /^[a-z][a-z0-9_]{0,63}$/i.test(code)) {
    parts.push(`(${code})`);
  }
  return parts.join(" ");
};

/** A signed-in existing account is the caller's, so there is nothing to delete. */
const keepAccount = () => Effect.runPromise(Effect.void);

/** What a WorkOS call threw, as it was thrown. */
class WorkosCallFailed extends Data.TaggedError("WorkosCallFailed")<{
  readonly cause: unknown;
}> {}

/** A WorkOS SDK call as an Effect; its failure keeps what it threw. */
const workosCall = <A>(call: () => Promise<A>) =>
  Effect.tryPromise({
    try: call,
    catch: (cause) => new WorkosCallFailed({ cause }),
  });

/** Runs an Effect here for Promise callers, rejecting with what WorkOS threw. */
const runForCaller = <A>(effect: Effect.Effect<A, WorkosCallFailed>) =>
  Effect.runPromise(
    effect.pipe(
      Effect.catchTag("WorkosCallFailed", (error) => Effect.die(error.cause))
    )
  );

const sealCookie = (
  auth: Pick<
    AuthenticationResponse,
    | "accessToken"
    | "authenticationMethod"
    | "impersonator"
    | "refreshToken"
    | "user"
  >,
  options: Pick<WorkosTestSessionOptions, "cookiePassword" | "redirectUri">
) =>
  workosCall(() =>
    sessionEncryption.sealData(
      {
        accessToken: auth.accessToken,
        refreshToken: auth.refreshToken,
        user: auth.user,
        impersonator: auth.impersonator,
        authenticationMethod: auth.authenticationMethod,
      },
      { password: options.cookiePassword, ttl: 0 }
    )
  ).pipe(
    Effect.map(
      (value): WorkosTestSessionCookie => ({
        name: WORKOS_SESSION_COOKIE_NAME,
        value,
        options: {
          httpOnly: true,
          maxAge: COOKIE_MAX_AGE_SECONDS,
          path: "/",
          sameSite: "lax",
          secure: new URL(options.redirectUri).protocol === "https:",
        },
      })
    )
  );

export const sealSessionCookie = (
  auth: Parameters<typeof sealCookie>[0],
  options: Parameters<typeof sealCookie>[1]
): Promise<WorkosTestSessionCookie> => runForCaller(sealCookie(auth, options));

const workosTestSession = Effect.fn("workosTestSession")(function* (
  options: WorkosTestSessionOptions
) {
  if (options.cookiePassword.length < 32) {
    return yield* Effect.die(
      new Error("WORKOS_COOKIE_PASSWORD must be at least 32 characters")
    );
  }
  const api = options.apiOrigin ? new URL(options.apiOrigin) : null;
  const workos = new WorkOS(options.apiKey, {
    clientId: options.clientId,
    ...(api && {
      apiHostname: api.hostname,
      https: api.protocol === "https:",
      ...(api.port && { port: Number(api.port) }),
    }),
  });
  if (options.account) {
    const account = options.account;
    const auth = yield* workosCall(() =>
      workos.userManagement.authenticateWithPassword({
        clientId: options.clientId,
        ...account,
      })
    );
    return {
      cleanup: keepAccount,
      cookie: yield* sealCookie(auth, options),
      email: account.email,
      userId: auth.user.id,
    } satisfies WorkosTestSession;
  }
  const email = testSessionEmail(options.label);
  const password = `${randomBytes(24).toString("base64url")}aA1!`;
  const user = yield* workosCall(() =>
    workos.userManagement.createUser({
      email,
      password,
      emailVerified: true,
      firstName: "Teak",
      lastName: "Test",
    })
  );
  const deleteUser = yield* Effect.cached(
    workosCall(() => workos.userManagement.deleteUser(user.id))
  );
  return yield* Effect.gen(function* () {
    const auth = yield* workosCall(() =>
      workos.userManagement.authenticateWithPassword({
        clientId: options.clientId,
        email,
        password,
      })
    );
    return {
      cleanup: () => runForCaller(deleteUser),
      cookie: yield* sealCookie(auth, options),
      email,
      userId: user.id,
    } satisfies WorkosTestSession;
  }).pipe(Effect.onError(() => Effect.ignore(deleteUser)));
});

/**
 * A signed-in WorkOS session for tests: the given account's, or a new user's
 * that `cleanup` deletes.
 */
export const createWorkosTestSession = (
  options: WorkosTestSessionOptions
): Promise<WorkosTestSession> => runForCaller(workosTestSession(options));
