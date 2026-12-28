import { APP_BASE_PATH } from "@teak/shared/web/webRoutes";
import { Effect, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";
import type * as Router from "effect/ui/Router";
import { addCardServices } from "@/components/forms/addCardServices";
import { preloadMenus } from "@/components/menus";
import { shortcutServices } from "@/components/shortcuts";
import { keepSession } from "@/lib/accessToken";
import { approachPage } from "@/lib/approachPage";
import { authGateAtom, during, runAuthGate } from "@/lib/authGate";
import { followPseudoLanguage } from "@/lib/followLanguage";
import { followSidebar } from "@/lib/followSidebar";
import type { AppSession } from "@/lib/pageData";
import { locationAtom } from "@/lib/routerAtom";
import { keepPageKept } from "@/lib/savedPage";
import { whenIdle } from "@/lib/scoped";
import { keepShareWorker } from "@/lib/share/registerShareWorker";
import { followTheme } from "@/lib/themePreference";

/** Whether the sidebar's frame is up, for someone who may use it. */
const frameOpenAtom = Atom.make(
  (get) =>
    get(authGateAtom).state === "open" &&
    !get(locationAtom).pathname.startsWith("/open/")
);

/** Starts each page's code and first reads as the person goes to it. */
const approachPages = (router: Router.Router) =>
  router.changes.pipe(
    Stream.drop(1),
    Stream.map(({ url }) => url.slice(APP_BASE_PATH.length) || "/"),
    Stream.runForEach((to) => Effect.forkDetach(approachPage(to))),
    Effect.forkScoped
  );

/** Where the session's first access token comes from. */
export type SessionTokens = Pick<
  Parameters<typeof keepSession>[0],
  "arrivingToken" | "pageToken"
>;

/** What runs behind the pages for as long as the app is open. */
export const appServices = (
  router: Router.Router,
  { sessionId, userId }: AppSession,
  tokens: SessionTokens
) =>
  Effect.all(
    [
      keepSession({ ...tokens, sessionId, userId }),
      runAuthGate(userId),
      approachPages(router),
      followPseudoLanguage,
      followSidebar,
      followTheme,
      keepShareWorker,
      keepPageKept,
      during(frameOpenAtom, (open) =>
        open
          ? Effect.all(
              [addCardServices, shortcutServices, whenIdle(preloadMenus)],
              {
                discard: true,
              }
            )
          : Effect.void
      ),
    ],
    { discard: true }
  );
