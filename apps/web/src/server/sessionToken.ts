import { Effect, type Option } from "effect";
import { SESSION_TOKEN_PATH } from "@/lib/authUrls";
import { reportServerError } from "./errorReport";
import { type RequestSession, renewSession } from "./requestSession";

const noStore = { "Cache-Control": "no-store" };

const answer = (body: unknown, init: ResponseInit = {}) =>
  Response.json(body, { ...init, headers: { ...noStore, ...init.headers } });

// Pages open since before `SESSION_TOKEN_PATH` ask WorkOS's TanStack adapter
// for their token: server functions with these ids, answered in Start's wire
// format (seroval's). Without them every open tab would ask its person to
// sign in again minutes after the deploy. Delete once such tabs are gone.
const ADAPTER_FUNCTIONS = "/app/_serverFn/";
const ADAPTER_CHECK_SESSION =
  "60140991e1b982fb9aef50435e5c62f179441ba54864b12c67c4ddb36e857935";
const ADAPTER_GET_TOKEN =
  "d246129cf2583d101700c36ea8f96e5fb4a46e9a16287eb1d7c7195568ad8cd3";
const ADAPTER_RENEW_TOKEN =
  "23f6c82f0371f9f6f4053398f887ab9fb9f4e6b6ddc9cba69871c4386ece5bcd";

type AdapterResult = boolean | string | null;

const CONSTANT_IDS = new Map<AdapterResult, number>([
  [null, 1],
  [true, 2],
  [false, 3],
]);

const adapterValue = (value: AdapterResult) =>
  typeof value === "string"
    ? // JSON's own escaping is enough: a token is base64url and dots.
      { t: 1, s: value }
    : { t: 2, s: CONSTANT_IDS.get(value) };

const adapterAnswer = (value: AdapterResult) =>
  answer(
    { t: 10, i: 0, p: { k: ["result"], v: [adapterValue(value)] }, o: 0 },
    { headers: { "x-tss-serialized": "true" } }
  );

const failed = (request: Request) => (error: { cause?: unknown }) =>
  Effect.sync(() => {
    reportServerError(error.cause, request);
    return answer(
      { error: "The session could not be renewed" },
      { status: 503 }
    );
  });

const renewed = (
  request: Request,
  session: RequestSession,
  respond: (token: string | null) => Response
) =>
  // The cookie is SameSite=Lax, which still lets other teakvault.com hosts
  // send it; only the app's own pages may rotate the session.
  (request.headers.get("origin") ?? new URL(request.url).origin) ===
  new URL(request.url).origin
    ? renewSession(session).pipe(
        Effect.map(respond),
        Effect.catch(failed(request))
      )
    : Effect.succeed(answer({ error: "Forbidden" }, { status: 403 }));

/**
 * `POST /app/session/token` gives the page a new access token, or null once
 * the session is over; the renewed session goes back in its cookie. None for
 * any other request.
 */
export const sessionTokenResponse = (
  request: Request,
  session: RequestSession
): Effect.Effect<Option.Option<Response>> => {
  const { pathname } = new URL(request.url);
  const route = `${request.method} ${pathname}`;
  switch (route) {
    case `POST ${SESSION_TOKEN_PATH}`:
      return Effect.asSome(
        renewed(request, session, (token) => answer({ token }))
      );
    case `POST ${ADAPTER_FUNCTIONS}${ADAPTER_RENEW_TOKEN}`:
      return Effect.asSome(renewed(request, session, adapterAnswer));
    case `GET ${ADAPTER_FUNCTIONS}${ADAPTER_GET_TOKEN}`:
      return Effect.succeedSome(adapterAnswer(session.accessToken));
    case `GET ${ADAPTER_FUNCTIONS}${ADAPTER_CHECK_SESSION}`:
      return Effect.succeedSome(adapterAnswer(session.auth.user !== null));
    default:
      return Effect.succeedNone;
  }
};
