/** A Cloudflare API stand-in for the WAF and R2 script tests. */
import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { CloudflareApi } from "./cloudflare-client.ts";

export interface RecordedCall {
  body: unknown;
  method: string;
  path: string;
}

/**
 * `CloudflareApi` over a fake fetch: `answer` gets each call (its path
 * without the API origin) and returns the `result` to wrap in a successful
 * envelope, or a Response to send as it is. Every call is recorded.
 */
export const fakeCloudflare = (
  answer: (call: RecordedCall) => unknown
): { calls: RecordedCall[]; layer: Layer.Layer<CloudflareApi> } => {
  const calls: RecordedCall[] = [];
  const fetcher = ((input: RequestInfo | URL, init?: RequestInit) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const request = new Request(input, init);
        const text = yield* Effect.promise(() => request.text());
        const call = {
          body: text ? JSON.parse(text) : undefined,
          method: request.method,
          path: request.url.replace("https://api.cloudflare.com/client/v4", ""),
        };
        calls.push(call);
        const result = answer(call);
        return result instanceof Response
          ? result
          : Response.json({ result, success: true });
      })
    )) as typeof fetch;
  return {
    calls,
    layer: CloudflareApi.layer("token").pipe(
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetcher))
    ),
  };
};
