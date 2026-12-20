import { redirect } from "@tanstack/react-router";
import { createIsomorphicFn, createServerFn } from "@tanstack/react-start";
import { getCookie } from "@tanstack/react-start/server";
import {
  LOCALE_COOKIE,
  loadMessages,
  type PartialMessages,
  type UiLocale,
} from "@teak/i18n";
import { getAuth, getSignInUrl } from "@workos/authkit-tanstack-react-start";
import type { AuthKitProviderProps } from "@workos/authkit-tanstack-react-start/client";
import { Effect } from "effect";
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
  accessToken?: string;
  initialAuth: NonNullable<AuthKitProviderProps["initialAuth"]>;
  locale: UiLocale;
  /**
   * The language's messages, left out for English: the app's code already
   * holds those (`englishMessages`), so the page doesn't carry ~80 KB of
   * them twice.
   */
  messages?: PartialMessages;
  sidebar: { defaultOpen: boolean; defaultWidth: number };
}

export type AppSessionResult = AppSession | { unavailable: true };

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
    ({ data }): Promise<AppSessionResult> =>
      runWeb(
        Effect.gen(function* () {
          const auth = yield* Effect.tryPromise(() => getAuth()).pipe(
            Effect.orElseSucceed(() => null)
          );
          if (!auth) {
            return { unavailable: true } as const;
          }
          if (!auth.user) {
            // A page load goes straight to hosted AuthKit, with its PKCE cookie;
            // a client navigation can't follow that cross-origin hop, so it goes
            // through /sign-in as a page load, since only the server answers it.
            if (data.pageLoad) {
              throw redirect({
                href: yield* Effect.promise(() =>
                  getSignInUrl({
                    data: {
                      returnPathname: appReturnPath(getSafeNextPath(data.path)),
                      redirectUri: configureWorkos().redirectUri,
                    },
                  })
                ),
              });
            }
            throw redirect({
              href: signInPath({ next: data.path }),
              reloadDocument: true,
            });
          }
          const { accessToken, ...initialAuth } = auth;
          const locale = localeFromCookie(getCookie(LOCALE_COOKIE));
          const messages =
            locale === "en"
              ? undefined
              : yield* Effect.promise(() => loadMessages(locale)).pipe(
                  timed("messages")
                );
          return {
            accessToken,
            initialAuth,
            locale,
            ...(messages ? { messages } : {}),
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
