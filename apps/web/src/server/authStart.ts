import { Clock, Effect } from "effect";
import { appCall } from "@/lib/appApi";
import { workosEntryRedirect } from "@/lib/auth-entry";
import { appReturnPath, NEXT_PARAM, REAUTH_PARAM } from "@/lib/authUrls";
import { getSafeNextPath } from "@/lib/safe-next-path";
import { beginSignIn, type RequestSession } from "./requestSession";
import { configuredWorkos } from "./workos";

const SIGNUPS_TIME_TO_LIVE_MS = 60_000;

/** The last answer, never a read in flight: teak/no-shared-promise says why. */
let signupsKept: { readonly at: number; readonly open: boolean } | undefined;

const signupsOpen = Effect.gen(function* () {
  const now = yield* Clock.currentTimeMillis;
  if (signupsKept && now - signupsKept.at < SIGNUPS_TIME_TO_LIVE_MS) {
    return signupsKept.open;
  }
  const mode = yield* appCall("getAuthConfig", {});
  signupsKept = { at: now, open: !mode.signupsDisabled };
  return signupsKept.open;
}).pipe(
  Effect.withSpan("web.signupsOpen"),
  Effect.orElseSucceed(() => false)
);

const noStore = { "Cache-Control": "no-store" };

/**
 * Starts hosted AuthKit for /sign-in and /sign-up. AuthKit binds its PKCE
 * cookie and state to this browser here, so sign-ins that didn't start in the
 * app (password reset and invitation emails, bookmarks) come through it too.
 */
export const workosAuthStart = Effect.fn("web.startWorkosAuth")(function* (
  request: Request,
  screen: "sign-in" | "sign-up",
  session: RequestSession
) {
  yield* Effect.annotateCurrentSpan("teak.auth.screen", screen);
  const config = yield* configuredWorkos;
  const url = new URL(request.url);
  const entry = workosEntryRedirect(url, session.auth.user !== null);
  if (entry) {
    return new Response(null, {
      status: 303,
      headers: { ...noStore, Location: entry.toString() },
    });
  }
  const signUp = screen === "sign-up" && (yield* signupsOpen);
  const location = yield* beginSignIn(session, {
    screen: signUp ? "sign-up" : "sign-in",
    returnPathname: appReturnPath(
      getSafeNextPath(url.searchParams.get(NEXT_PARAM))
    ),
    redirectUri: config.redirectUri,
    // After a failed callback, ask for credentials again so an existing
    // AuthKit session can't send the browser straight back into the failure.
    ...(url.searchParams.has(REAUTH_PARAM) && { maxAge: 0 }),
  });
  return new Response(null, {
    status: 303,
    headers: { ...noStore, Location: location },
  });
});
