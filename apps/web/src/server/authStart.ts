import {
  getAuth,
  getSignInUrl,
  getSignUpUrl,
} from "@workos/authkit-tanstack-react-start";
import { Cache, Effect, Exit } from "effect";
import { callV1 } from "@/lib/appApi";
import { workosEntryRedirect } from "@/lib/auth-entry";
import { NEXT_PARAM, REAUTH_PARAM } from "@/lib/authUrls";
import { getSafeNextPath } from "@/lib/safe-next-path";
import { runWeb } from "./runtime";
import { configureWorkos } from "./workos";

// The admin pause switch changes rarely, so every sign-up click shouldn't wait
// on a backend round trip to read it: an open-or-closed answer is kept for a
// minute. A failed read isn't kept, and counts as closed.
const signupsMode = Effect.runSync(
  Cache.makeWith(
    (_: "signups") =>
      Effect.tryPromise(() => callV1("getAuthConfig", {})).pipe(
        Effect.map((mode) => !mode.signupsDisabled),
        Effect.withSpan("web.signupsOpen")
      ),
    {
      capacity: 1,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? "1 minute" : 0),
    }
  )
);

const signupsOpen = Cache.get(signupsMode, "signups").pipe(
  Effect.orElseSucceed(() => false)
);

const noStore = { "Cache-Control": "no-store" };

/**
 * Starts hosted AuthKit for /sign-in and /sign-up. AuthKit binds its PKCE
 * cookie and state to this browser here, so sign-ins that didn't start in the
 * app (password reset and invitation emails, bookmarks) come through it too.
 */
export const startWorkosAuth = (
  request: Request,
  screen: "sign-in" | "sign-up"
): Promise<Response> => runWeb(workosAuthStart(request, screen));

const workosAuthStart = Effect.fn("web.startWorkosAuth")(function* (
  request: Request,
  screen: "sign-in" | "sign-up"
) {
  yield* Effect.annotateCurrentSpan("teak.auth.screen", screen);
  const config = configureWorkos();
  const url = new URL(request.url);
  const { user } = yield* Effect.promise(() => getAuth());
  const entry = workosEntryRedirect(url, Boolean(user));
  if (entry) {
    return new Response(null, {
      status: 303,
      headers: { ...noStore, Location: entry.toString() },
    });
  }
  const options = {
    returnPathname: getSafeNextPath(url.searchParams.get(NEXT_PARAM)) ?? "/",
    redirectUri: config.redirectUri,
    // After a failed callback, ask for credentials again so an existing
    // AuthKit session can't send the browser straight back into the failure.
    ...(url.searchParams.has(REAUTH_PARAM) && { maxAge: 0 }),
  };
  const signUp = screen === "sign-up" && (yield* signupsOpen);
  const location = yield* Effect.promise(() =>
    signUp ? getSignUpUrl({ data: options }) : getSignInUrl({ data: options })
  );
  return new Response(null, {
    status: 303,
    headers: { ...noStore, Location: location },
  });
});
