import { LOCALE_COOKIE } from "@teak/i18n";
import { Effect, Option } from "effect";
import { Cookies } from "effect/http";
import { PageRoute, WorkerRoute } from "@/lib/appRoutes";
import { localeFromCookie } from "@/lib/locale";
import {
  handleShareAction,
  handleShareVisit,
} from "@/lib/share/shareActionRoute";
import appCss from "@/styles/globals.css?url";
import { authCallback } from "./authCallback";
import { workosAuthStart } from "./authStart";
import { notFoundPage } from "./notFoundPage";
import { pageSession } from "./pageSession";
import type { RequestContext } from "./requestContext";
import { endSession, type RequestSession } from "./requestSession";
import {
  adapterResponse,
  answer,
  fromOwnPage,
  sessionTokenResponse,
} from "./sessionToken";
import { configureWorkos } from "./workos";

/**
 * Ends the session and answers WorkOS's logout URL, which comes back to the
 * home page (an allowed logout URL in WorkOS). The browser follows the URL
 * itself, since a fetch can't; the session's cookies are cleared on this
 * response, with the session hint (`withSession`): the home page is the site,
 * which would otherwise still show "Open Teak".
 */
const signOut = (request: Request, session: RequestSession) =>
  fromOwnPage(
    request,
    Effect.suspend(() =>
      endSession(session, new URL("/", configureWorkos().origin).toString())
    ).pipe(Effect.map((url) => answer({ url })))
  );

const handlers = (request: Request, session: RequestSession) =>
  ({
    Callback: { GET: () => authCallback(request) },
    Session: {
      GET: () => Effect.map(pageSession(session), (own) => answer(own)),
    },
    SessionToken: { POST: () => sessionTokenResponse(request, session) },
    Share: {
      GET: () => Effect.sync(() => handleShareVisit(request)),
      POST: () => Effect.promise(() => handleShareAction(request)),
    },
    SignIn: { GET: () => workosAuthStart(request, "sign-in", session) },
    SignOut: { POST: () => signOut(request, session) },
    SignUp: { GET: () => workosAuthStart(request, "sign-up", session) },
  }) satisfies Record<(typeof WorkerRoute.Type)["_tag"], unknown>;

/**
 * Everything under /app that isn't a page: signing in and out, the session,
 * the share sheet's target, and the 404 page for an address the app doesn't
 * have. None for a page, which the router renders.
 */
export const workerResponse = Effect.fnUntraced(function* (
  request: Request,
  { nonce, session }: Pick<RequestContext, "nonce" | "session">
) {
  const adapter = yield* adapterResponse(request, session);
  if (Option.isSome(adapter)) {
    return adapter;
  }
  const { pathname } = new URL(request.url);
  const route = WorkerRoute.parse(pathname);
  if (Option.isNone(route)) {
    if (Option.isSome(PageRoute.parse(pathname))) {
      return Option.none<Response>();
    }
    const cookies = Cookies.parseHeader(request.headers.get("cookie") ?? "");
    return Option.some(
      yield* notFoundPage(
        localeFromCookie(cookies[LOCALE_COOKIE]),
        nonce,
        appCss
      )
    );
  }
  const methods: Partial<
    Record<string, () => Effect.Effect<Response, unknown>>
  > = handlers(request, session)[route.value._tag];
  // A HEAD request is a GET whose body the runtime drops.
  const respond = methods[request.method === "HEAD" ? "GET" : request.method];
  return Option.some(
    respond
      ? yield* respond()
      : new Response(null, {
          status: 405,
          headers: { Allow: Object.keys(methods).join(", ") },
        })
  );
});
