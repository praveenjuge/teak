import { Data, Effect } from "effect";
import type { Context, Env as HonoEnv, MiddlewareHandler, Next } from "hono";
import { routePath } from "hono/route";
import type { Bindings, BindingsEnv, TeakConfig } from "../services";
import { inClientTrace } from "../services/clientTraces";
import { type Invocation, runEntryPoint } from "./entry";

// A Hono route's boundary. A route is an Effect from its context to a
// Response, with the request's binding services provided. It ends early
// with `answer(response)` (a typed `HttpAnswer`, never a throw); any other
// failure or defect is reported, then reaches the app's `onError`, which
// logs it and answers 500.

/** The route's answer, given before it reached the end. */
export class HttpAnswer extends Data.TaggedError("HttpAnswer")<{
  readonly response: Response;
}> {}

/** Ends the route with `response`. */
export const answer = (response: Response): Effect.Effect<never, HttpAnswer> =>
  Effect.fail(new HttpAnswer({ response }));

/** Ends the route with a JSON body. */
export const answerJson = (
  body: unknown,
  status: number,
  headers: Record<string, string> = {}
): Effect.Effect<never, HttpAnswer> =>
  answer(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", ...headers },
    })
  );

/** What every route's Hono env has: the Worker's bindings. */
export interface RouteEnv extends HonoEnv {
  Bindings: BindingsEnv;
}

/** The request's `waitUntil`; Hono's `app.request` in tests has none. */
const invocationCtx = (c: Context): Invocation["ctx"] => {
  try {
    return c.executionCtx;
  } catch {
    return {
      waitUntil: (promise) => {
        promise.catch(() => undefined);
      },
    };
  }
};

const runRoute = <A, E>(
  c: Context,
  effect: Effect.Effect<A, E, Bindings | TeakConfig>
): Promise<A> => {
  const ctx = invocationCtx(c);
  return runEntryPoint(
    { ctx, env: c.env as BindingsEnv },
    effect.pipe(
      Effect.annotateLogs({
        "http.method": c.req.method,
        "http.route": routePath(c),
      }),
      Effect.withSpan(`${c.req.method} ${routePath(c)}`, {
        attributes: {
          "http.request.method": c.req.method,
          "http.route": routePath(c),
        },
        kind: "server",
      }),
      inClientTrace(c.req.raw.headers, (promise) => ctx.waitUntil(promise))
    )
  );
};

const answered = <E>(
  effect: Effect.Effect<Response, E | HttpAnswer, Bindings | TeakConfig>
): Effect.Effect<Response, Exclude<E, HttpAnswer>, Bindings | TeakConfig> =>
  effect.pipe(
    Effect.catchIf(
      (error): error is HttpAnswer => error instanceof HttpAnswer,
      ({ response }) => Effect.succeed(response)
    )
  ) as Effect.Effect<Response, Exclude<E, HttpAnswer>, Bindings | TeakConfig>;

/**
 * A Hono handler that runs `route` as the request's one Effect: an
 * `HttpAnswer` is its answer, anything else that fails rejects to the
 * app's `onError`.
 */
export const handle =
  <E extends RouteEnv, P extends string = string>(
    route: (
      c: Context<E, P>
    ) => Effect.Effect<Response, unknown, Bindings | TeakConfig>
  ) =>
  (c: Context<E, P>): Promise<Response> =>
    runRoute(c as unknown as Context, answered(route(c)));

/**
 * A Hono middleware run as an Effect: `next` runs the rest of the chain;
 * an `HttpAnswer` answers instead of it.
 */
export const handleMiddleware =
  <E extends RouteEnv>(
    middleware: (
      c: Context<E>,
      next: Effect.Effect<void>
    ) => Effect.Effect<void, unknown, Bindings | TeakConfig>
  ): MiddlewareHandler<E> =>
  async (c, next: Next) => {
    const response = await runRoute(
      c as unknown as Context,
      answered(
        middleware(
          c,
          Effect.promise(() => next())
        ).pipe(Effect.as(undefined as unknown as Response))
      )
    );
    return response ?? undefined;
  };
