import { createServerFn } from "@tanstack/react-start";
import { Effect } from "effect";
import { currentSession, endSession } from "@/server/requestSession";
import { runWeb } from "@/server/runtime";
import { configureWorkos } from "@/server/workos";

/**
 * Ends the session and returns WorkOS's logout URL, which comes back to the
 * home page (an allowed logout URL in WorkOS). The browser follows the URL
 * itself, since a fetch can't; the session's cookies are cleared on this
 * response, with the session hint (`withSession`): the home page is the site,
 * which would otherwise still show "Open Teak".
 */
export const signOutWorkos = createServerFn({ method: "POST" }).handler(() =>
  runWeb(
    Effect.gen(function* () {
      const { origin } = configureWorkos();
      const returnTo = new URL("/", origin).toString();
      return { url: yield* endSession(currentSession(), returnTo) };
    })
  )
);
