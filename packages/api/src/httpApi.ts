import { Option, Schema } from "effect";
import type { HttpMethod } from "effect/http";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSchema,
  HttpApiSecurity,
  OpenApi,
} from "effect/http-api";
import { PUBLIC_API_BODIES } from "./bodies";
import {
  PUBLIC_API_OPERATIONS,
  type PublicApiOperationId,
  publicApiPathParams,
} from "./contract";
import {
  API_AREAS,
  type BodyOf,
  type OperationOf,
  type PathNamesOf,
  type QueryOf,
  type ResponseOf,
} from "./openapi/areas";
import type { ApiOperation, OperationSecurity } from "./openapi/build";
import { ApiError } from "./schemas/meta";

/** `Authorization: Bearer`, with what the document says about the token. */
const bearer = (format: string, description: string) =>
  HttpApiSecurity.bearer.pipe(
    HttpApiSecurity.annotateMerge(OpenApi.annotations({ description, format }))
  );

/**
 * A key, OAuth token or Teak app session, sent as `Authorization: Bearer`.
 * Every operation but the four that take no credential (or WorkOS Connect's
 * own) needs it; the backend checks it and answers a refusal itself.
 */
export class V1Auth extends HttpApiMiddleware.Service<V1Auth>()(
  "@teak/api/V1Auth",
  {
    requiredForClient: true,
    security: {
      bearerAuth: bearer(
        "OAuth access token or teakapi_ API key",
        "Bearer token. Accepts either an OAuth 2.0 access token (obtained via browser sign-in; expires after 1 hour and is refreshable) or a teakapi_ API key."
      ),
    },
  }
) {}

/**
 * A Teak app's own sign-in, for the operations marked `access: "session"`:
 * an AuthKit session token, sent as `Authorization: Bearer`.
 */
export class V1Session extends HttpApiMiddleware.Service<V1Session>()(
  "@teak/api/V1Session",
  {
    requiredForClient: true,
    security: {
      session: bearer(
        "AuthKit session access token",
        "A Teak app's own sign-in. The account operations marked session-only take nothing else."
      ),
    },
  }
) {}

/**
 * WorkOS Connect's own token, for disconnecting an app
 * (`disconnectOAuthConsent`). The operation checks it itself.
 */
export class V1Connect extends HttpApiMiddleware.Service<V1Connect>()(
  "@teak/api/V1Connect",
  {
    requiredForClient: true,
    security: {
      connectRevocation: bearer(
        "WorkOS Connect API access JWT",
        "Signed Connect token for https://teakvault.com/api. New application-wide disconnects require a live access token. Expired tokens can replay a completed receipt or resume an already acknowledged operation; API keys, refresh tokens and session tokens are rejected."
      ),
    },
  }
) {}

/** The middleware each kind of caller goes through. */
const SECURITY_MIDDLEWARE = {
  connect: V1Connect,
  key: V1Auth,
  session: V1Session,
} as const;

type Spec<Id extends PublicApiOperationId> = (typeof PUBLIC_API_OPERATIONS)[Id];

type RouterPath<Path extends string> =
  Path extends `${infer Head}{${infer Name}}${infer Rest}`
    ? `${Head}:${Name}${RouterPath<Rest>}`
    : Path;

type ParamsOf<Id extends PublicApiOperationId> = [PathNamesOf<Id>] extends [
  never,
]
  ? never
  : Schema.Struct<Record<PathNamesOf<Id>, Schema.String>>;

type Areas = typeof API_AREAS;
type Area = keyof Areas;

type SuccessOf<Id extends PublicApiOperationId> = [ResponseOf<Id>] extends [
  never,
]
  ? HttpApiSchema.NoContent
  : ResponseOf<Id>;

type DecodedOf<S> = [S] extends [never]
  ? undefined
  : S extends Schema.Top
    ? S["Type"]
    : never;

/** An operation's request as its schemas decode it (`decodeV1Request`). */
export interface V1Input<Id extends PublicApiOperationId> {
  readonly body: DecodedOf<BodyOf<Id>>;
  readonly params: Readonly<Record<PathNamesOf<Id>, string>>;
  readonly query: [QueryOf<Id>] extends [never]
    ? Readonly<Record<never, never>>
    : DecodedOf<QueryOf<Id>>;
}

/** The middleware an operation goes through, if any. */
type SecurityOf<Id extends PublicApiOperationId> =
  OperationOf<Id> extends { security: "none" }
    ? never
    : OperationOf<Id> extends { security: "connect" }
      ? V1Connect
      : OperationOf<Id> extends { security: "session" }
        ? V1Session
        : V1Auth;

/**
 * An endpoint with its schemas' types filled in: `HttpApiEndpoint.make`
 * called with them, as {@link endpointOf} calls it.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- only its return type is used, below.
const typedEndpoint = <
  Method extends HttpMethod.HttpMethod,
  const Id extends string,
  const Path extends `/${string}`,
  Params extends Schema.Top,
  Query extends Schema.Top,
  Payload extends Schema.Top,
  const Success extends Schema.Top,
>(
  method: Method,
  id: Id,
  path: Path,
  options: {
    params?: Params;
    query?: Query;
    payload?: Payload;
    success?: Success;
  }
) =>
  HttpApiEndpoint.make(method)(id, path, {
    ...options,
    error: ApiError,
  } as never) as unknown as HttpApiEndpoint.HttpApiEndpoint<
    Id,
    Method,
    Path,
    ReturnType<typeof paramsCodec<Params>>,
    ReturnType<typeof paramsCodec<Query>>,
    Payload extends Schema.Top ? Schema.toCodecJson<Payload> : never,
    never,
    Schema.toCodecJson<Success>,
    Schema.toCodecJson<typeof ApiError>
  >;

/** The type `HttpApiEndpoint` gives a params or query schema. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- only its return type is used, above.
declare const paramsCodec: <S extends Schema.Top>(
  schema: S
) => [S] extends [never] ? never : Schema.toCodecStringTree<S>;

/** One operation's endpoint type, as `TeakApi` declares it. */
export type V1EndpointOf<Id extends PublicApiOperationId> = EndpointOf<Id>;

type EndpointOf<Id extends PublicApiOperationId> = Id extends unknown
  ? EndpointFor<Id>
  : never;

type EndpointFor<Id extends PublicApiOperationId> =
  ReturnType<
    typeof typedEndpoint<
      Spec<Id>["method"],
      Id,
      RouterPath<Spec<Id>["path"]>,
      ParamsOf<Id>,
      QueryOf<Id>,
      BodyOf<Id>,
      SuccessOf<Id>
    >
  > extends infer Endpoint
    ? [SecurityOf<Id>] extends [never]
      ? Endpoint
      : HttpApiEndpoint.AddMiddleware<Endpoint, SecurityOf<Id>>
    : never;

const routerPath = (path: string) =>
  path.replace(/\{(\w+)\}/g, ":$1") as `/${string}`;

const bodyOf = (
  id: PublicApiOperationId,
  operation: ApiOperation
): Schema.Top | undefined =>
  (PUBLIC_API_BODIES as Partial<Record<string, Schema.Top>>)[id] ??
  operation.body;

const ENDPOINTS = new Map<PublicApiOperationId, HttpApiEndpoint.Top>();

/** One operation's endpoint. */
const endpointOf = <Id extends PublicApiOperationId>(
  id: Id,
  operation: ApiOperation
): EndpointOf<Id> => {
  const { method, path } = PUBLIC_API_OPERATIONS[id];
  const names = publicApiPathParams(id);
  const status = operation.status ?? (operation.response ? 200 : 204);
  const { response } = operation;
  const successes = [status, ...Object.keys(operation.orStatus ?? {})].map(
    (code) =>
      response
        ? response.pipe(HttpApiSchema.status(Number(code)))
        : HttpApiSchema.Empty(Number(code))
  );
  const security = operation.security ?? "key";
  const errors = [
    ...(security === "session" ? [403] : []),
    ...Object.keys(operation.errors ?? {}).map(Number),
  ].map((code) => ApiError.pipe(HttpApiSchema.status(code)));
  const payload = bodyOf(id, operation);
  const endpoint = HttpApiEndpoint.make(method)(id, routerPath(path), {
    ...(names.length > 0
      ? {
          params: Schema.Struct(
            Object.fromEntries(names.map((name) => [name, Schema.String]))
          ),
        }
      : {}),
    ...(operation.query ? { query: operation.query } : {}),
    ...(payload ? { payload } : {}),
    success: successes,
    error: errors.length > 0 ? errors : ApiError,
  } as never).annotateMerge(
    OpenApi.annotations({
      identifier: id,
      summary: operation.summary,
      ...(operation.description ? { description: operation.description } : {}),
    })
  );
  ENDPOINTS.set(id, endpoint as unknown as HttpApiEndpoint.Top);
  return (
    security === "none"
      ? endpoint
      : endpoint.middleware(SECURITY_MIDDLEWARE[security] as typeof V1Auth)
  ) as never;
};

type GroupOf<A extends Area> = HttpApiGroup.HttpApiGroup<
  A,
  EndpointOf<keyof Areas[A] & PublicApiOperationId>
>;

const groupOf = <A extends Area>(area: A): GroupOf<A> => {
  const endpoints = Object.entries(API_AREAS[area]).map(([id, operation]) =>
    endpointOf(id as PublicApiOperationId, operation as ApiOperation)
  );
  const group = HttpApiGroup.make(area) as unknown as {
    add: (...endpoints: readonly unknown[]) => unknown;
  };
  return group.add(...endpoints) as never;
};

/**
 * The public API. A group per area, named as `src/openapi` names the
 * areas; an endpoint per operation, named by its `operationId`.
 */
export class TeakApi extends HttpApi.make("teak")
  .add(groupOf("meta"))
  .add(groupOf("cards"))
  .add(groupOf("tags"))
  .add(groupOf("folders"))
  .add(groupOf("highlights"))
  .add(groupOf("exports"))
  .add(groupOf("account"))
  .add(groupOf("cardHelpers"))
  .add(groupOf("transfers"))
  .add(groupOf("organizing"))
  .annotateMerge(
    OpenApi.annotations({
      title: "Teak API",
      version: "v1",
      description:
        "Public API for creating, querying, and syncing Teak cards. A 429 response carries Retry-After, RateLimit-Remaining, and RateLimit-Reset in seconds, plus RateLimit-Limit when the limit is known. A 503 SERVICE_UNAVAILABLE response means the service was briefly busy; retry after its Retry-After seconds.",
      servers: [
        { url: "https://teakvault.com/api" },
        { url: "https://api.teakvault.com" },
      ],
    })
  ) {}

/** The area (group) each operation is in. */
export const V1_GROUP_OF = Object.fromEntries(
  Object.entries(API_AREAS).flatMap(([area, operations]) =>
    Object.keys(operations).map((id) => [id, area])
  )
) as Record<PublicApiOperationId, Area>;

export const V1_AREAS = Object.keys(API_AREAS) as readonly Area[];
/** The operations in an area. */
export const v1OperationsIn = (area: Area) =>
  Object.keys(API_AREAS[area]) as PublicApiOperationId[];

/**
 * An operation as its area declares it. Its `query` is the declared struct
 * (numbers and booleans as such), not the endpoint's string-tree codec.
 */
export const v1Declaration = (id: PublicApiOperationId): ApiOperation =>
  (API_AREAS[V1_GROUP_OF[id]] as Record<string, ApiOperation>)[
    id
  ] as ApiOperation;

/** Who may call an operation, as its area declares it: `key` by default. */
export const v1Security = (id: PublicApiOperationId): OperationSecurity =>
  v1Declaration(id).security ?? "key";

/** Whether an operation reads a JSON request body. */
export const v1ReadsBody = (id: PublicApiOperationId): boolean =>
  bodyOf(id, v1Declaration(id)) !== undefined;

/** An operation's endpoint, as `TeakApi` declares it. */
export const v1Endpoint = (id: PublicApiOperationId): HttpApiEndpoint.Top =>
  Option.getOrThrowWith(
    Option.fromUndefinedOr(ENDPOINTS.get(id)),
    () => new Error(`${id} has no endpoint`)
  );
