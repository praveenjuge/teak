import { Data, Effect } from "effect";

// Ending a route early (src/boundary/router.ts): `answer(response)` is a
// typed `HttpAnswer`, never a throw, and the router serves its response.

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
