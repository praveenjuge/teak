import { Context, Effect, Layer, Scope } from "effect";
import {
  HttpRouter,
  HttpServerError,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import type { Env } from "../backend/env";
import type { Bindings, TeakConfig } from "../services";
import { inClientTrace } from "../services/clientTraces";
import { HttpAnswer } from "./route";

// The backend's routes on effect/http's HttpRouter. One request is one
// Effect run under `runEntryPoint` (src/boundary/entry.ts): a route answers
// a web Response, ends early with `answer(...)` (HttpAnswer), or fails, and
// the app turns a failure into its 500. The router is built once, when the
// app is created.

/** The request as the Worker got it, with its `env` and `ctx`. */
export class WorkerRequest extends Context.Service<
  WorkerRequest,
  {
    readonly ctx: { waitUntil: (promise: Promise<unknown>) => void };
    readonly env: Env;
    readonly request: Request;
  }
>()("teak/WorkerRequest") {}

/** What a route may use: the request, the bindings and config. */
export type RouteServices =
  | Bindings
  | HttpRouter.RouteContext
  | TeakConfig
  | WorkerRequest;

/** A route's handler: the request in, a Response out. */
export type RouteHandler = (
  request: WorkerRequest["Service"]
) => Effect.Effect<Response, unknown, RouteServices>;

/**
 * Each route's own web Response, handed back as it is: rebuilding one
 * (`toWeb`) would drop a WebSocket upgrade's socket and refuse its 101.
 */
const rawResponses = new WeakMap<
  HttpServerResponse.HttpServerResponse,
  Response
>();

/** The route's answer, `HttpAnswer` included, as the router serves it. */
const served = (
  method: string,
  path: string,
  handler: RouteHandler
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  unknown,
  RouteServices
> =>
  Effect.gen(function* () {
    const request = yield* WorkerRequest;
    return yield* handler(request).pipe(
      Effect.catchIf(
        (error): error is HttpAnswer => error instanceof HttpAnswer,
        ({ response }) => Effect.succeed(response)
      ),
      Effect.annotateLogs({ "http.method": method, "http.route": path }),
      Effect.withSpan(`${method} ${path}`, {
        attributes: { "http.request.method": method, "http.route": path },
        kind: "server",
      }),
      inClientTrace(request.request.headers, (promise) =>
        request.ctx.waitUntil(promise)
      ),
      Effect.map((response) => {
        const served = HttpServerResponse.fromWeb(response);
        rawResponses.set(served, response);
        return served;
      })
    );
  });

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" | "*";

/** A route: method, path (`/v1/cards/:cardId`, `/app/*`) and handler. */
export interface WebRoute {
  readonly handler: RouteHandler;
  readonly method: Method;
  readonly path: `/${string}`;
}

export const route = (
  method: Method,
  path: `/${string}`,
  handler: RouteHandler
): WebRoute => ({ handler, method, path });

/** `routes` under `prefix`: `/dev` + `/seed` is `/dev/seed`. */
export const prefixed = (
  prefix: `/${string}`,
  routes: readonly WebRoute[]
): WebRoute[] =>
  routes.map((each) => ({ ...each, path: `${prefix}${each.path}` }));

/**
 * `routes`, each run after `guard`: an `HttpAnswer` from the guard answers
 * instead of the route, as a middleware would.
 */
export const guarded = (
  guard: (
    request: WorkerRequest["Service"]
  ) => Effect.Effect<void, unknown, RouteServices>,
  routes: readonly WebRoute[]
): WebRoute[] =>
  routes.map((each) => ({
    ...each,
    handler: (request) => Effect.andThen(guard(request), each.handler(request)),
  }));

/** The request's query parameter `name`, if it has one. */
export const queryParam = (request: Request, name: string) =>
  new URL(request.url).searchParams.get(name) ?? undefined;

/** The request's JSON body, or null when it has none or isn't JSON. */
export const jsonBody = <A = Record<string, unknown>>(request: Request) =>
  Effect.tryPromise(() => request.json() as Promise<A>).pipe(
    Effect.orElseSucceed(() => null)
  );

const withoutBody = (response: Response) =>
  new Response(null, {
    headers: response.headers,
    status: response.status,
    statusText: response.statusText,
  });

/** Registers `routes` with the router. */
export const routesLayer = (routes: readonly WebRoute[]) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const router = yield* HttpRouter.HttpRouter;
      for (const { handler, method, path } of routes) {
        yield* router.add(method, path, served(method, path, handler));
      }
    })
  );

/** The request's path parameter `name`. */
export const pathParam = (name: string) =>
  Effect.map(HttpRouter.params, (params) => params[name] ?? "");

/**
 * The app's routes as one Effect per request; built once. Answers null for
 * a request no route took.
 */
export const makeRouter = (routes: readonly WebRoute[]) => {
  const httpEffect = Effect.runSync(
    HttpRouter.toHttpEffect(routesLayer(routes)).pipe(
      // Routes check their own parameters (a user ID's 400, not a 404).
      Effect.provideService(HttpRouter.RouterConfig, {
        maxParamLength: 2048,
      }),
      Scope.provide(Scope.makeUnsafe())
    )
  ) as unknown as Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    unknown,
    RouteServices | HttpServerRequest.HttpServerRequest | Scope.Scope
  >;
  return (
    request: WorkerRequest["Service"]
  ): Effect.Effect<Response | null, unknown, Bindings | TeakConfig> =>
    httpEffect.pipe(
      Effect.map((response) => {
        const answered =
          rawResponses.get(response) ?? HttpServerResponse.toWeb(response);
        // HEAD runs the GET route (HttpRouter), without its body.
        return request.request.method === "HEAD"
          ? withoutBody(answered)
          : answered;
      }),
      Effect.catchIf(
        (error) =>
          HttpServerError.isHttpServerError(error) &&
          error.reason._tag === "RouteNotFound",
        () => Effect.succeed(null)
      ),
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(request.request)
      ),
      Effect.provideService(WorkerRequest, request),
      Effect.scoped
    ) as Effect.Effect<Response | null, unknown, Bindings | TeakConfig>;
};
