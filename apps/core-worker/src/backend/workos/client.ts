import { WORKOS_SESSION_ID } from "@teak/shared/workosIds";
import { Effect, Schema } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  type HttpClientResponse,
} from "effect/http";
import { discardBody, vendorHttpClient } from "../../http/safeHttpClient";
import { readSecret, settings } from "../../services/config";
import { checkWorkosApiBase } from "./workosApi";

// The WorkOS Management API calls Teak makes: Settings' signed-in devices and
// connected apps, account deletion, the hourly failed sign-in report. The
// origin is fixed (production, or a loopback emulator), every ID is encoded
// into its path and a redirect is refused, so neither an ID nor a cursor can
// send the key anywhere else. Nothing is retried here: each caller has its own
// way (the deletion stage backs off, Settings asks the person to try again).

export interface WorkosEnv {
  WORKOS_API_BASE_URL?: string;
  WORKOS_API_KEY?: string;
}

const TIMEOUT_MS = 10_000;

export const isWorkosApiConfigured = (env: WorkosEnv) =>
  readSecret(env, settings.workosApiKey) !== undefined;

/**
 * A WorkOS call that didn't work. `message` is safe to log: it names WorkOS's
 * status and request ID, never the request, which carries the key.
 */
export class WorkosCallFailed extends Schema.TaggedError<WorkosCallFailed>()(
  "WorkosCallFailed",
  { message: Schema.String, status: Schema.optional(Schema.Number) }
) {}

const failed = (message: string, status?: number) =>
  new WorkosCallFailed({ message, status });

const isRefused = (status: number) => status < 200 || status >= 300;

/** Path segments under the API's origin, each encoded. */
const apiPath = (...segments: string[]) =>
  `/${segments.map(encodeURIComponent).join("/")}`;

/**
 * Sends one request with the API key and reads its answer with `read`, both
 * within the timeout. Any status outside 2xx fails.
 */
const send = <A>(
  env: WorkosEnv,
  request: HttpClientRequest.HttpClientRequest,
  read: (
    response: HttpClientResponse.HttpClientResponse
  ) => Effect.Effect<A, WorkosCallFailed>
): Effect.Effect<A, WorkosCallFailed> =>
  Effect.gen(function* () {
    const apiKey = readSecret(env, settings.workosApiKey);
    if (!apiKey) {
      return yield* failed("workos_api_key_missing");
    }
    const base = yield* Effect.fromResult(
      checkWorkosApiBase(env.WORKOS_API_BASE_URL)
    ).pipe(Effect.mapError(() => failed("workos_api_base_invalid")));
    const client = yield* HttpClient.HttpClient;
    const response = yield* client
      .execute(
        request.pipe(
          HttpClientRequest.prependUrl(base.origin),
          HttpClientRequest.acceptJson,
          HttpClientRequest.setHeader("user-agent", "teak-core-worker"),
          HttpClientRequest.bearerToken(apiKey)
        )
      )
      .pipe(Effect.mapError(() => failed("workos_unreachable")));
    if (isRefused(response.status)) {
      yield* discardBody(response);
      const requestId = response.headers["x-request-id"];
      return yield* failed(
        `workos_status_${response.status}${requestId ? ` (${requestId})` : ""}`,
        response.status
      );
    }
    return yield* read(response);
  }).pipe(
    Effect.timeoutOrElse({
      duration: TIMEOUT_MS,
      orElse: () => Effect.fail(failed("workos_timeout")),
    }),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
    Effect.provide(vendorHttpClient()),
    Effect.withSpan("WorkOS.call")
  );

/** A GET whose JSON answer must fit `schema`. */
const read = <A, I>(
  env: WorkosEnv,
  path: string,
  query: Record<string, number | string | undefined>,
  schema: Schema.Codec<A, I>
) =>
  send(env, HttpClientRequest.get(path, { urlParams: query }), (response) =>
    response.json.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(schema)),
      Effect.mapError(() => failed("workos_answer_invalid"))
    )
  );

/** A request to remove something; what WorkOS no longer has counts as done. */
const remove = (env: WorkosEnv, request: HttpClientRequest.HttpClientRequest) =>
  send(env, request, discardBody).pipe(
    Effect.catchIf(
      ({ status }) => status === 404,
      () => Effect.void
    )
  );

const ListMetadata = Schema.Struct({
  after: Schema.optional(Schema.NullOr(Schema.String)),
});

export interface WorkosSession {
  createdAt: number;
  expiresAt: number;
  id: string;
  /** `active`, `expired` or `revoked`. */
  status: string;
  updatedAt?: number;
  userAgent: string | null;
}

const SessionsAnswer = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.String.check(Schema.isPattern(WORKOS_SESSION_ID)),
      user_id: Schema.String,
      status: Schema.String,
      user_agent: Schema.optional(Schema.NullOr(Schema.String)),
      created_at: Schema.String,
      expires_at: Schema.String,
      updated_at: Schema.optional(Schema.NullOr(Schema.String)),
    })
  ),
  list_metadata: ListMetadata,
});

/** One page of a user's AuthKit sessions, newest first. */
export const workosSessions = Effect.fn("WorkOS.sessions")(function* (
  env: WorkosEnv,
  workosUserId: string,
  options: { after?: string; limit: number }
): Effect.fn.Return<
  { after: string | null; sessions: WorkosSession[] },
  WorkosCallFailed
> {
  const page = yield* read(
    env,
    apiPath("user_management", "users", workosUserId, "sessions"),
    { limit: options.limit, after: options.after, order: "desc" },
    SessionsAnswer
  );
  const after = page.list_metadata.after || null;
  if (page.data.length > options.limit || (after && after === options.after)) {
    return yield* failed("workos_sessions_page_invalid");
  }
  const sessions: WorkosSession[] = [];
  for (const session of page.data) {
    const createdAt = Date.parse(session.created_at);
    const expiresAt = Date.parse(session.expires_at);
    const updatedAt = Date.parse(session.updated_at ?? "");
    if (
      session.user_id !== workosUserId ||
      !Number.isFinite(createdAt) ||
      !Number.isFinite(expiresAt)
    ) {
      return yield* failed("workos_session_invalid");
    }
    sessions.push({
      id: session.id,
      status: session.status,
      userAgent: session.user_agent ?? null,
      createdAt,
      expiresAt,
      ...(Number.isFinite(updatedAt) ? { updatedAt } : {}),
    });
  }
  return { after, sessions };
});

/** Signs one session out. */
export const revokeWorkosSession = (env: WorkosEnv, sessionId: string) =>
  remove(
    env,
    HttpClientRequest.post("/user_management/sessions/revoke").pipe(
      HttpClientRequest.bodyJsonUnsafe({ session_id: sessionId })
    )
  );

/** Deletes a user, with their sessions and app authorizations. */
export const deleteWorkosUser = (env: WorkosEnv, workosUserId: string) =>
  remove(
    env,
    HttpClientRequest.delete(apiPath("user_management", "users", workosUserId))
  );

const MAX_APP_PAGES = 20;

const AuthorizedAppsAnswer = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      application: Schema.Struct({
        client_id: Schema.String,
        id: Schema.String,
      }),
    })
  ),
  list_metadata: ListMetadata,
});

const authorizedAppsPath = (workosUserId: string, ...app: string[]) =>
  apiPath(
    "user_management",
    "users",
    workosUserId,
    "authorized_applications",
    ...app
  );

/** The WorkOS app the user authorized for a client, if any. */
export const authorizedAppFor = Effect.fn("WorkOS.authorizedApp")(function* (
  env: WorkosEnv,
  workosUserId: string,
  clientId: string
): Effect.fn.Return<string | undefined, WorkosCallFailed> {
  let after: string | undefined;
  let found: string | undefined;
  for (let page = 0; page < MAX_APP_PAGES; page++) {
    const result: typeof AuthorizedAppsAnswer.Type = yield* read(
      env,
      authorizedAppsPath(workosUserId),
      { after, limit: 100 },
      AuthorizedAppsAnswer
    );
    for (const { application } of result.data) {
      if (application.client_id === clientId) {
        if (found && found !== application.id) {
          return yield* failed("workos_authorized_apps_ambiguous");
        }
        found = application.id;
      }
    }
    const next = result.list_metadata.after;
    if (!next) {
      return found;
    }
    if (next === after) {
      return yield* failed("workos_authorized_apps_cursor_invalid");
    }
    after = next;
  }
  return yield* failed("workos_authorized_apps_page_limit");
});

/** Takes away the user's authorization of an app. */
export const deleteAuthorizedApp = (
  env: WorkosEnv,
  workosUserId: string,
  appId: string
) =>
  remove(
    env,
    HttpClientRequest.delete(authorizedAppsPath(workosUserId, appId))
  );

// Events are read by `parseWorkosAuthFailure`, which skips one it can't use.
const EventsAnswer = Schema.Struct({
  data: Schema.Array(Schema.Unknown),
  list_metadata: Schema.optional(ListMetadata),
});

/** One page of WorkOS's event log. */
export const workosEvents = (
  env: WorkosEnv,
  query: {
    /** WorkOS takes either `range_start` or `after`, not both. */
    after?: string;
    events: string;
    limit: number;
    range_end: string;
    range_start?: string;
  }
) => read(env, "/events", query, EventsAnswer);
