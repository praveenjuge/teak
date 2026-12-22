import { redirect } from "@tanstack/react-router";
import { createIsomorphicFn, createServerFn } from "@tanstack/react-start";
import { getCookie } from "@tanstack/react-start/server";
import {
  LOCALE_COOKIE,
  loadMessages,
  type PartialMessages,
  type UiLocale,
} from "@teak/i18n";
import { Effect } from "effect";
import { beginSignIn, currentSession } from "@/server/requestSession";
import { runWeb } from "@/server/runtime";
import { timed } from "@/server/serverTiming";
import { configureWorkos } from "@/server/workos";
import { appReturnPath, signInPath } from "./authUrls";
import { localeFromCookie } from "./locale";
import { getSafeNextPath } from "./safe-next-path";
import {
  SIDEBAR_COOKIE_NAME,
  SIDEBAR_WIDTH_COOKIE_NAME,
  sidebarOpenFromCookie,
  sidebarWidthFromCookie,
} from "./sidebarState";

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

/**
 * Whether the router is rendering a page load on the server. A later
 * navigation runs in the browser, which calls the server for the session.
 */
export const isPageLoad = createIsomorphicFn()
  .server(() => true)
  .client(() => false);

/**
 * What every signed-in page needs from the server: the session, the person's
 * language and its messages, and the sidebar they left. Without a session it
 * redirects to sign-in.
 */
export const loadAppSession = createServerFn({ method: "GET" })
  .validator((data: { pageLoad: boolean; path: string }) => {
    // The types hold for the app's own calls; a request built by hand gets
    // checked here. The path is always the page's own, never another origin.
    const input: unknown = data;
    const { pageLoad, path } = (input ?? {}) as Partial<
      Record<string, unknown>
    >;
    if (
      typeof path !== "string" ||
      !path.startsWith("/") ||
      path.startsWith("//")
    ) {
      throw new Error("loadAppSession needs the page's path");
    }
    return { pageLoad: pageLoad === true, path };
  })
  .handler(
    ({ data }): Promise<AppSession> =>
      runWeb(
        Effect.gen(function* () {
          const session = currentSession();
          const { auth } = session;
          if (!auth.user) {
            // A page load goes straight to hosted AuthKit, with its PKCE cookie;
            // a client navigation can't follow that cross-origin hop, so it goes
            // through /sign-in as a page load, since only the server answers it.
            if (data.pageLoad) {
              throw redirect({
                href: yield* beginSignIn(session, {
                  screen: "sign-in",
                  returnPathname: appReturnPath(getSafeNextPath(data.path)),
                  redirectUri: configureWorkos().redirectUri,
                }),
              });
            }
            throw redirect({
              href: signInPath({ next: data.path }),
              reloadDocument: true,
            });
          }
          const locale = localeFromCookie(getCookie(LOCALE_COOKIE));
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
              defaultOpen: sidebarOpenFromCookie(
                getCookie(SIDEBAR_COOKIE_NAME)
              ),
              defaultWidth: sidebarWidthFromCookie(
                getCookie(SIDEBAR_WIDTH_COOKIE_NAME)
              ),
            },
          };
        }).pipe(timed("session"))
      )
  );
