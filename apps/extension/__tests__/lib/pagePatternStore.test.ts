/// <reference types="bun" />

import { PAGE_PATTERNS } from "@teak/shared/service/pagePatterns";
import {
  afterEach,
  beforeEach,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect, Layer } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { TestClock } from "effect/testing";
import { captureOwnerKey } from "../../lib/captureOwner";
import {
  PATTERNS_FRESH_MS,
  PATTERNS_RETRY_MS,
  PagePatternStore,
} from "../../lib/pagePatternStore";
import { installChromeStorage } from "../helpers/chromeStorage";

const originalChrome = globalThis.chrome;
const originalApiUrl = process.env.VITE_PUBLIC_API_URL;
let stored: Map<string, unknown>;

const NEW_X = { ...PAGE_PATTERNS.x, posts: ["article.post"] };

const served = (x: unknown, etag: string) => () =>
  Response.json(
    { version: "1", pagePatterns: { ...PAGE_PATTERNS, x } },
    { headers: { etag } }
  );

const backend = (...answers: (() => Response)[]) => {
  const asked: (string | undefined)[] = [];
  const layer = PagePatternStore.layer(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.sync(() => {
          asked.push(request.headers["if-none-match"]);
          const answer = answers.shift() ?? (() => new Response(null));
          return HttpClientResponse.fromWeb(request, answer());
        })
      )
    )
  );
  return { asked, layer };
};

beforeEach(() => {
  process.env.VITE_PUBLIC_API_URL = "https://api.test.example";
  stored = installChromeStorage();
  stored.set(captureOwnerKey(), "user_a");
});

afterEach(() => {
  globalThis.chrome = originalChrome;
  if (originalApiUrl === undefined) {
    delete process.env.VITE_PUBLIC_API_URL;
  } else {
    process.env.VITE_PUBLIC_API_URL = originalApiUrl;
  }
});

it.effect("uses the built-in patterns until the backend answers", () => {
  const { layer } = backend(served(NEW_X, '"a"'));
  return Effect.gen(function* () {
    const store = yield* PagePatternStore;
    expect(yield* store.current).toEqual(PAGE_PATTERNS);
    yield* store.refresh;
    expect((yield* store.current).x).toEqual(NEW_X);
  }).pipe(Effect.provide(layer));
});

it.effect("asks again only when old, and keeps an unchanged answer", () => {
  const { asked, layer } = backend(
    served(NEW_X, '"a"'),
    () => new Response(null, { status: 304 })
  );
  return Effect.gen(function* () {
    const store = yield* PagePatternStore;
    yield* store.refresh;
    yield* store.refresh;
    expect(asked).toEqual([undefined]);
    yield* TestClock.adjust(PATTERNS_FRESH_MS);
    yield* store.refresh;
    yield* store.refresh;
    expect(asked).toEqual([undefined, '"a"']);
    expect((yield* store.current).x).toEqual(NEW_X);
  }).pipe(Effect.provide(layer));
});

it.effect("keeps the last patterns when the backend fails, and retries", () => {
  const { asked, layer } = backend(
    served(NEW_X, '"a"'),
    () => new Response("down", { status: 503 }),
    served(PAGE_PATTERNS.x, '"b"')
  );
  return Effect.gen(function* () {
    const store = yield* PagePatternStore;
    yield* store.refresh;
    yield* TestClock.adjust(PATTERNS_FRESH_MS);
    yield* store.refresh;
    expect((yield* store.current).x).toEqual(NEW_X);
    yield* TestClock.adjust(PATTERNS_RETRY_MS);
    yield* store.refresh;
    expect(asked).toHaveLength(3);
    expect((yield* store.current).x).toEqual(PAGE_PATTERNS.x);
  }).pipe(Effect.provide(layer));
});

it.effect("asks for nothing while signed out", () => {
  stored.delete(captureOwnerKey());
  const { asked, layer } = backend(served(NEW_X, '"a"'));
  return Effect.gen(function* () {
    yield* (yield* PagePatternStore).refresh;
    expect(asked).toEqual([]);
  }).pipe(Effect.provide(layer));
});
