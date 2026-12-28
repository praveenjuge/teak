import { LOCALE_COOKIE, loadMessages } from "@teak/shared/i18n";
import { Effect } from "effect";
import { Cookies } from "effect/http";
import { appReturnPath } from "@/lib/authUrls";
import { localeFromCookie } from "@/lib/locale";
import type { AppSession } from "@/lib/pageData";
import { getSafeNextPath } from "@/lib/safe-next-path";
import {
  SIDEBAR_COOKIE_NAME,
  SIDEBAR_WIDTH_COOKIE_NAME,
  sidebarOpenFromCookie,
  sidebarWidthFromCookie,
} from "@/lib/sidebarState";
import { beginSignIn, type RequestSession } from "./requestSession";
import { timed } from "./serverTiming";
import { configuredWorkos } from "./workos";

/**
 * What every signed-in page needs from the server: the session, the person's
 * language and its messages, and the sidebar they left. Null when signed out.
 */
export const pageSession = (
  session: RequestSession
): Effect.Effect<AppSession | null> =>
  Effect.gen(function* () {
    const { auth } = session;
    if (!auth.user) {
      return null;
    }
    const cookies = Cookies.parseHeader(
      session.request.headers.get("cookie") ?? ""
    );
    const locale = localeFromCookie(cookies[LOCALE_COOKIE]);
    const messages =
      locale === "en"
        ? undefined
        : yield* Effect.promise(() => loadMessages(locale)).pipe(
            timed("messages")
          );
    return {
      accessToken: auth.accessToken,
      locale,
      ...(messages ? { messages } : {}),
      sessionId: auth.sessionId,
      userId: auth.user.id,
      sidebar: {
        defaultOpen: sidebarOpenFromCookie(cookies[SIDEBAR_COOKIE_NAME]),
        defaultWidth: sidebarWidthFromCookie(
          cookies[SIDEBAR_WIDTH_COOKIE_NAME]
        ),
      },
    };
  }).pipe(timed("session"));

/**
 * Hosted AuthKit's address for a page loaded signed out, which returns to
 * `path` (inside the app, without /app).
 */
export const signInForPage = (session: RequestSession, path: string) =>
  Effect.flatMap(configuredWorkos, ({ redirectUri }) =>
    beginSignIn(session, {
      screen: "sign-in",
      returnPathname: appReturnPath(getSafeNextPath(path)),
      redirectUri,
    })
  );
