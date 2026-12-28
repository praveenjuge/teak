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
import { accountOperations } from "./openapi/account";
import type { ApiOperation, OperationSecurity } from "./openapi/build";
import { cardHelperOperations } from "./openapi/cardHelpers";
import { cardOperations } from "./openapi/cards";
import { exportOperations } from "./openapi/exports";
import { folderOperations } from "./openapi/folders";
import { highlightOperations } from "./openapi/highlights";
import { metaOperations } from "./openapi/meta";
import { organizingOperations } from "./openapi/organizing";
import { tagOperations } from "./openapi/tags";
import { transferOperations } from "./openapi/transfers";
import { ApiError } from "./schemas/meta";

/**
 * A key, OAuth token or Teak app session, sent as `Authorization: Bearer`.
 * Every operation but the four that take no credential (or WorkOS Connect's
 * own) needs it; the Core Worker checks it and answers a refusal itself.
 */
export class V1Auth extends HttpApiMiddleware.Service<V1Auth>()(
  "@teak/api/V1Auth",
  {
    requiredForClient: true,
    security: { bearerAuth: HttpApiSecurity.bearer },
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
    security: { session: HttpApiSecurity.bearer },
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
    security: { connectRevocation: HttpApiSecurity.bearer },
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

type PathNames<Path extends string> =
  Path extends `${string}{${infer Name}}${infer Rest}`
    ? Name | PathNames<Rest>
    : never;

type ParamsOf<Id extends PublicApiOperationId> = [
  PathNames<Spec<Id>["path"]>,
] extends [never]
  ? never
  : Schema.Struct<Record<PathNames<Spec<Id>["path"]>, Schema.String>>;

const AREAS = {
  meta: metaOperations,
  cards: cardOperations,
  tags: tagOperations,
  folders: folderOperations,
  highlights: highlightOperations,
  exports: exportOperations,
  account: accountOperations,
  cardHelpers: cardHelperOperations,
  transfers: transferOperations,
  organizing: organizingOperations,
} as const;

type Areas = typeof AREAS;
type Area = keyof Areas;
type AreaOperations = { [A in Area]: Areas[A] }[Area];
type Operation<Id extends PublicApiOperationId> =
  AreaOperations extends infer Ops
    ? Ops extends Record<Id, infer Op>
      ? Op
      : never
    : never;

type QueryOf<Id extends PublicApiOperationId> =
  Operation<Id> extends { query: infer Query extends Schema.Top }
    ? Query
    : never;

type PayloadOf<Id extends PublicApiOperationId> =
  Id extends keyof typeof PUBLIC_API_BODIES
    ? (typeof PUBLIC_API_BODIES)[Id]
    : Operation<Id> extends { body: infer Body extends Schema.Top }
      ? Body
      : never;

type SuccessOf<Id extends PublicApiOperationId> =
  Operation<Id> extends { response: infer Response extends Schema.Top }
    ? Response
    : HttpApiSchema.NoContent;

type DecodedOf<S> = [S] extends [never]
  ? undefined
  : S extends Schema.Top
    ? S["Type"]
    : never;

/** An operation's request as its schemas decode it (`decodeV1Request`). */
export interface V1Input<Id extends PublicApiOperationId> {
  readonly body: DecodedOf<PayloadOf<Id>>;
  readonly params: Readonly<Record<PathNames<Spec<Id>["path"]>, string>>;
  readonly query: [QueryOf<Id>] extends [never]
    ? Readonly<Record<never, never>>
    : DecodedOf<QueryOf<Id>>;
}

/** The middleware an operation goes through, if any. */
type SecurityOf<Id extends PublicApiOperationId> =
  Operation<Id> extends { security: "none" }
    ? never
    : Operation<Id> extends { security: "connect" }
      ? V1Connect
      : Operation<Id> extends { security: "session" }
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
      PayloadOf<Id>,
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
  const endpoints = Object.entries(AREAS[area]).map(([id, operation]) =>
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
  Object.entries(AREAS).flatMap(([area, operations]) =>
    Object.keys(operations).map((id) => [id, area])
  )
) as Record<PublicApiOperationId, Area>;

export const V1_AREAS = Object.keys(AREAS) as readonly Area[];
/** The operations in an area. */
export const v1OperationsIn = (area: Area) =>
  Object.keys(AREAS[area]) as PublicApiOperationId[];

/**
 * An operation as its area declares it. Its `query` is the declared struct
 * (numbers and booleans as such), not the endpoint's string-tree codec.
 */
export const v1Declaration = (id: PublicApiOperationId): ApiOperation =>
  (AREAS[V1_GROUP_OF[id]] as Record<string, ApiOperation>)[id] as ApiOperation;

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
