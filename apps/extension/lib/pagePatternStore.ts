import { CLIENT_LISTS_PATH } from "@teak/shared/service/clientListsPath";
import {
  type PagePatterns,
  readPagePatterns,
} from "@teak/shared/service/pagePatterns";
import {
  Clock,
  Context,
  Data,
  Effect,
  Layer,
  Option,
  Schema,
  Semaphore,
} from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { browser } from "wxt/browser";
import { browserCall, readStored } from "./browserCall";
import { captureOwner, siteStorageKey, teakSite } from "./captureOwner";

/** How long served patterns are used before asking whether they changed. */
export const PATTERNS_FRESH_MS = 6 * 60 * 60_000;
export const PATTERNS_RETRY_MS = 15 * 60_000;

export const pagePatternsKey = () => siteStorageKey("teakPagePatterns");

const Kept = Schema.Struct({
  etag: Schema.optionalKey(Schema.String),
  nextCheckAt: Schema.Number,
  patterns: Schema.optionalKey(Schema.Unknown),
});
type Kept = typeof Kept.Type;

const Served = Schema.Struct({ pagePatterns: Schema.Unknown });

class PatternsUnavailable extends Data.TaggedError("PatternsUnavailable")<{
  readonly status: number;
}> {}

const readKept: Effect.Effect<Kept> = Effect.suspend(() =>
  readStored(browser.storage.local, pagePatternsKey())
).pipe(
  Effect.map((value) =>
    Option.getOrElse(Schema.decodeUnknownOption(Kept)(value), (): Kept => ({
      nextCheckAt: 0,
    }))
  ),
  Effect.orElseSucceed((): Kept => ({ nextCheckAt: 0 }))
);

const keep = (kept: Kept) =>
  browserCall("storage.set", () =>
    browser.storage.local.set({ [pagePatternsKey()]: kept })
  );

/** What the backend serves now; `kept`'s own answer when it hasn't changed. */
const ask = Effect.fn("pagePatterns.ask")(function* (kept: Kept) {
  const client = yield* HttpClient.HttpClient;
  const response = yield* client.get(`${teakSite()}${CLIENT_LISTS_PATH}`, {
    headers:
      kept.etag && kept.patterns !== undefined
        ? { "if-none-match": kept.etag }
        : {},
  });
  if (response.status === 304) {
    return { etag: kept.etag, patterns: kept.patterns };
  }
  if (response.status !== 200) {
    return yield* new PatternsUnavailable({ status: response.status });
  }
  const { pagePatterns } =
    yield* HttpClientResponse.schemaBodyJson(Served)(response);
  return { etag: response.headers.etag, patterns: pagePatterns };
});

/**
 * The page patterns the backend serves, kept in the extension's storage so a
 * page never waits for them. Without any, the built-in ones are used.
 */
export class PagePatternStore extends Context.Service<
  PagePatternStore,
  {
    readonly current: Effect.Effect<PagePatterns>;
    /** Asks the backend again when signed in and the kept ones are old. */
    readonly refresh: Effect.Effect<void>;
  }
>()("teak/extension/PagePatternStore") {
  static readonly layer = (
    httpClient: Layer.Layer<HttpClient.HttpClient> = FetchHttpClient.layer
  ) =>
    Layer.effect(
      PagePatternStore,
      Effect.gen(function* () {
        const client = yield* HttpClient.HttpClient;
        const oneAtATime = yield* Semaphore.make(1);
        const refresh = Effect.gen(function* () {
          const kept = yield* readKept;
          const now = yield* Clock.currentTimeMillis;
          // A clock set back must not keep old patterns until it catches up.
          const due =
            now >= kept.nextCheckAt ||
            kept.nextCheckAt - now > PATTERNS_FRESH_MS;
          if (!(due && (yield* captureOwner))) {
            return;
          }
          yield* ask(kept).pipe(
            Effect.timeout("10 seconds"),
            Effect.flatMap(({ etag, patterns }) =>
              keep({
                ...(etag ? { etag } : {}),
                nextCheckAt: now + PATTERNS_FRESH_MS,
                patterns,
              })
            ),
            Effect.catch(() =>
              keep({ ...kept, nextCheckAt: now + PATTERNS_RETRY_MS })
            )
          );
        }).pipe(
          Effect.provideService(HttpClient.HttpClient, client),
          Effect.provideService(FetchHttpClient.RequestInit, {
            credentials: "omit",
          }),
          Effect.ignore({ log: "Debug" })
        );
        return PagePatternStore.of({
          current: Effect.map(readKept, ({ patterns }) =>
            readPagePatterns(patterns)
          ),
          refresh: oneAtATime.withPermits(1)(refresh),
        });
      })
    ).pipe(Layer.provide(httpClient));
}
