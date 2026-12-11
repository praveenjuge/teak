import { Context, Data, Effect, Layer, Scope } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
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

/** No route here took the request; the app hands it on. */
export class NotRouted extends Data.TaggedError("NotRouted") {}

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
      Effect.map(HttpServerResponse.fromWeb)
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

/** Every request no route took fails as `NotRouted`. */
const notRouted = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    yield* router.add("*", "*", Effect.fail(new NotRouted()));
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
    HttpRouter.toHttpEffect(
      Layer.mergeAll(routesLayer(routes), notRouted)
    ).pipe(Scope.provide(Scope.makeUnsafe()))
  ) as unknown as Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    unknown,
    RouteServices | HttpServerRequest.HttpServerRequest | Scope.Scope
  >;
  return (
    request: WorkerRequest["Service"]
  ): Effect.Effect<Response | null, unknown, Bindings | TeakConfig> =>
    httpEffect.pipe(
      Effect.map((response) => HttpServerResponse.toWeb(response)),
      Effect.catchIf(
        (error): error is NotRouted => error instanceof NotRouted,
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
