import { Effect, type Option } from "effect";
import { reportServerError } from "./errorReport";
import { type RequestSession, renewSession } from "./requestSession";

const noStore = { "Cache-Control": "no-store" };

export const answer = (body: unknown, init: ResponseInit = {}) =>
  Response.json(body, { ...init, headers: { ...noStore, ...init.headers } });

// Pages open since before `/app/session/token` ask WorkOS's TanStack adapter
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

/**
 * Runs `respond` for the app's own pages only. The cookie is SameSite=Lax,
 * which still lets other teakvault.com hosts send it, and only the app may
 * renew or end the session.
 */
export const fromOwnPage = <E, R>(
  request: Request,
  respond: Effect.Effect<Response, E, R>
): Effect.Effect<Response, E, R> => {
  const { origin } = new URL(request.url);
  return (request.headers.get("origin") ?? origin) === origin
    ? respond
    : Effect.succeed(answer({ error: "Forbidden" }, { status: 403 }));
};

const renewed = (
  request: Request,
  session: RequestSession,
  respond: (token: string | null) => Response
) =>
  fromOwnPage(
    request,
    renewSession(session).pipe(
      Effect.map(respond),
      Effect.catch(failed(request))
    )
  );

/**
 * `POST /app/session/token` gives the page a new access token, or null once
 * the session is over; the renewed session goes back in its cookie.
 */
export const sessionTokenResponse = (
  request: Request,
  session: RequestSession
): Effect.Effect<Response> =>
  renewed(request, session, (token) => answer({ token }));

/** What a page from before that route asks, none for any other request. */
export const adapterResponse = (
  request: Request,
  session: RequestSession
): Effect.Effect<Option.Option<Response>> => {
  const { pathname } = new URL(request.url);
  switch (`${request.method} ${pathname}`) {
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
