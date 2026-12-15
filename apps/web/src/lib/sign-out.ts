import { isRedirect } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { appendResponseHeader } from "@tanstack/react-start/server";
import { signOut } from "@workos/authkit-tanstack-react-start";
import { Effect } from "effect";
import { serializeCookie } from "@/lib/cookie";
import { sessionHintCookies } from "@/lib/session-hint";
import { runWeb } from "@/server/runtime";
import { configureWorkos } from "@/server/workos";

/**
 * Ends the session and returns WorkOS's logout URL, which comes back to the
 * home page (an allowed logout URL in WorkOS). AuthKit's signOut answers
 * with a redirect whose headers clear the session cookie; the browser
 * follows the URL itself, since a fetch can't, so those headers go on this
 * response. So does clearing the session hint: the home page is the site,
 * which never runs the app's middleware, and would otherwise still show
 * "Open Teak".
 */
export const signOutWorkos = createServerFn({ method: "POST" }).handler(() =>
  runWeb(
    Effect.gen(function* () {
      const { origin } = configureWorkos();
      const returnTo = new URL("/", origin).toString();
      for (const cookie of sessionHintCookies(origin, false)) {
        appendResponseHeader("Set-Cookie", serializeCookie(cookie));
      }
      return yield* Effect.tryPromise(() =>
        signOut({ data: { returnTo } })
      ).pipe(
        Effect.as({ url: returnTo }),
        Effect.catch(({ cause }) => {
          if (!(isRedirect(cause) && cause.options.href)) {
            return Effect.die(cause);
          }
          return Effect.sync(() => {
            for (const value of cause.headers.getSetCookie()) {
              appendResponseHeader("Set-Cookie", value);
            }
            return { url: cause.options.href as string };
          });
        })
      );
    })
  )
);
