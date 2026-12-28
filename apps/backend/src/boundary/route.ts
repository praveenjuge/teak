import { Data, Effect } from "effect";

// Ending a route early (src/boundary/router.ts): `answer(response)` is a
// typed `HttpAnswer`, never a throw, and the router serves its response.

export class HttpAnswer extends Data.TaggedError("HttpAnswer")<{
  readonly response: Response;
}> {}

export const answer = (response: Response): Effect.Effect<never, HttpAnswer> =>
  Effect.fail(new HttpAnswer({ response }));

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
