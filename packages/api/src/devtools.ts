import { Effect, Layer, Schema, Tracer } from "effect";
import { DevTools, DevToolsClient, DevToolsSchema } from "effect/devtools";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

// Effect DevTools in `bun run dev`: every Effect span shows in the Effect
// DevTools panel (the Effect VS Code extension, which listens on
// ws://localhost:34437). The apps never talk to the panel themselves: the
// local stack runs a relay (scripts/dev/local-stack/devtools.ts) that is
// always there while dev runs and forwards to the panel only when it is
// open, so nothing queues up or logs connection errors without it.
// `TEAK_DEVTOOLS=0 bun run dev` starts no relay, and nothing here runs.

/** Where the relay takes a run's spans as NDJSON (`devToolsBatch`). */
export const DEVTOOLS_SPANS_PATH = "/spans";

/** The relay's span endpoint for a relay origin such as `http://127.0.0.1:4321`. */
export const devToolsSpansUrl = (origin: string) =>
  `${origin.replace(/\/+$/, "")}${DEVTOOLS_SPANS_PATH}`;

/** The relay's WebSocket for a relay origin. */
export const devToolsSocketUrl = (origin: string) =>
  origin.replace(/^http/, "ws").replace(/\/+$/, "");

/**
 * Mirrors the current tracer's spans to the relay over a WebSocket, for a
 * runtime that lives as long as the page or process (the browser, Bun).
 * Provide the tracer to mirror (if any) to this layer.
 */
export const devToolsWebSocket = (origin: string): Layer.Layer<never> =>
  DevTools.layer(devToolsSocketUrl(origin));

const RequestJson = Schema.toCodecJson(DevToolsSchema.Request);
const encodeRequest = Schema.encodeUnknownOption(RequestJson);

/** One run's DevTools messages as NDJSON; a message that won't encode is left out. */
export const devToolsNdjson = (
  requests: readonly DevToolsSchema.Request[]
): string =>
  requests
    .flatMap((request) => {
      const encoded = encodeRequest(request);
      return encoded._tag === "Some"
        ? [`${JSON.stringify(encoded.value)}\n`]
        : [];
    })
    .join("");

/** Sends one run's messages to the relay; a relay that's gone is ignored. */
const send = (url: string, body: string) =>
  HttpClient.HttpClient.use((client) =>
    client.execute(
      HttpClientRequest.post(url).pipe(
        HttpClientRequest.bodyText(body, "application/x-ndjson")
      )
    )
  ).pipe(Effect.timeout("5 seconds"), Effect.ignore);

/**
 * Mirrors the current tracer's spans for a runtime that can't keep a socket
 * between requests (a Worker invocation): the run's span starts, events and
 * ends are kept and posted to the relay as NDJSON when the layer closes,
 * with `waitUntil` keeping the post alive past the answer. Provide the
 * tracer to mirror to this layer.
 */
export const devToolsBatch = (
  origin: string,
  waitUntil: (promise: Promise<unknown>) => void
): Layer.Layer<never, never, never> =>
  Layer.effect(Tracer.Tracer, DevToolsClient.makeTracer).pipe(
    Layer.provide(
      Layer.effect(
        DevToolsClient.DevToolsClient,
        Effect.gen(function* () {
          const requests: DevToolsSchema.Request[] = [];
          const services = yield* Effect.context<never>();
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              if (requests.length > 0) {
                waitUntil(
                  Effect.runPromiseWith(services)(
                    send(
                      devToolsSpansUrl(origin),
                      devToolsNdjson(requests)
                    ).pipe(
                      Effect.provide(FetchHttpClient.layer),
                      Effect.withTracerEnabled(false)
                    )
                  )
                );
              }
            })
          );
          return DevToolsClient.DevToolsClient.of({
            sendUnsafe: (request) => {
              requests.push(request);
            },
          });
        })
      )
    )
  );
