import { isRedirect } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { signOut } from "@workos/authkit-tanstack-react-start";
import { Effect } from "effect";
import { signInUrl } from "@/lib/authUrls";
import { runWeb } from "@/server/runtime";
import { configureWorkos } from "@/server/workos";

/**
 * Ends the session and returns WorkOS's logout URL, which comes back to
 * sign-in. AuthKit's signOut clears the session cookie and answers with a
 * redirect; the browser follows it itself, since a fetch can't. The session
 * hint clears on the next request, when the middleware sees no session.
 */
export const signOutWorkos = createServerFn({ method: "POST" }).handler(() =>
  runWeb(
    Effect.gen(function* () {
      const returnTo = signInUrl(configureWorkos().origin).toString();
      return yield* Effect.tryPromise(() =>
        signOut({ data: { returnTo } })
      ).pipe(
        Effect.as({ url: returnTo }),
        Effect.catch(({ cause }) =>
          isRedirect(cause) && cause.options.href
            ? Effect.succeed({ url: cause.options.href })
            : Effect.die(cause)
        )
      );
    })
  )
);
