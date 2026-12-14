import { createFileRoute } from "@tanstack/react-router";
import { handleCallbackRoute } from "@workos/authkit-tanstack-react-start";
import { Effect } from "effect";
import { authMethodCookie } from "@/lib/auth-method";
import { signInPath } from "@/lib/authUrls";
import { type CookieInit, withCookies } from "@/lib/cookie";
import { sessionHintCookie } from "@/lib/session-hint";
import { runWeb } from "@/server/runtime";
import { configureWorkos } from "@/server/workos";

export const Route = createFileRoute("/callback")({
  server: {
    handlers: {
      GET: (ctx) =>
        runWeb(
          Effect.gen(function* () {
            // Crawlers fetch /callback bare. With no code and no state there is
            // nothing to redeem or clear, so send them to sign-in without
            // AuthKit logging a failed callback.
            const query = new URL(ctx.request.url).searchParams;
            if (!(query.has("code") || query.has("state"))) {
              return new Response(null, {
                status: 302,
                headers: {
                  "Cache-Control": "no-store",
                  Location: new URL(signInPath(), ctx.request.url).toString(),
                },
              });
            }
            const { origin } = configureWorkos();
            let signedIn = false;
            let method: string | undefined;
            const response = yield* Effect.promise(() =>
              handleCallbackRoute({
                onSuccess: ({ authenticationMethod }) => {
                  signedIn = true;
                  method = authenticationMethod;
                },
                // Ask for credentials again, so an existing AuthKit session can't
                // send the browser straight back into the same failure.
                errorRedirectUrl: signInPath({ reauth: true }),
              })(ctx)
            );
            if (!signedIn) {
              return response;
            }
            const cookies: CookieInit[] = [sessionHintCookie(origin, true)];
            if (method) {
              cookies.push(
                authMethodCookie(method, new URL(origin).protocol === "https:")
              );
            }
            return withCookies(response, cookies);
          })
        ),
    },
  },
});
