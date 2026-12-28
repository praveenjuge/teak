import {
  describe,
  expect,
  it,
  TestClock,
} from "@teak/shared/testing/effectTest";
import { Effect, Fiber, Stream } from "effect";
import { type TagOperation, TeakApiError, TeakClient } from "./effect";
import { asFetch } from "./testSupport";

const page = (id: string, nextCursor: string | null) => ({
  items: [{ id, content: id }],
  pageInfo: { hasMore: nextCursor !== null, nextCursor },
});

const layerFor = (
  answer: (url: URL, request: Request) => Response | Promise<Response>,
  seen: string[] = []
) =>
  TeakClient.layer({
    baseUrl: "https://api.example",
    retries: 0,
    tokenProvider: { getAccessToken: () => "token" },
    fetch: asFetch((input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      seen.push(`${request.method} ${url.pathname}${url.search}`);
      return Promise.resolve(answer(url, request));
    }),
  });

describe("teak-sdk/effect", () => {
  it.effect(
    "a refused call fails with a TeakApiError that catchTag catches",
    () =>
      Effect.gen(function* () {
        const teak = yield* TeakClient;
        const caught = yield* teak.cards
          .get("card_1")
          .pipe(
            Effect.catchTag("TeakApiError", (error) =>
              Effect.succeed(`${error.code} ${error.kind} ${error.status}`)
            )
          );
        expect(caught).toBe("NOT_FOUND not_found 404");
      }).pipe(
        Effect.provide(
          layerFor(() =>
            Response.json(
              { code: "NOT_FOUND", error: "No card" },
              { status: 404 }
            )
          )
        )
      )
  );

  it.effect(
    "a token provider's TeakApiError is the call's failure, not a defect",
    () =>
      Effect.gen(function* () {
        const teak = yield* TeakClient;
        const caught = yield* teak.cards
          .get("card_1")
          .pipe(
            Effect.catchTag("TeakApiError", (error) =>
              Effect.succeed(error.code)
            )
          );
        expect(caught).toBe("UNAUTHORIZED");
      }).pipe(
        Effect.provide(
          TeakClient.layer({
            baseUrl: "https://api.example",
            retries: 0,
            tokenProvider: {
              getAccessToken: () =>
                Promise.reject(new TeakApiError("UNAUTHORIZED")),
            },
            fetch: asFetch(() => Promise.resolve(Response.json({}))),
          })
        )
      )
  );

  it("TeakApiError is an Error with the code's default message", () => {
    const error = new TeakApiError("RATE_LIMITED");
    expect(error).toBeInstanceOf(Error);
    expect(error._tag).toBe("TeakApiError");
    expect(error.message).toBe(
      "Too many requests. Wait a moment and try again."
    );
  });

  it.effect(
    "pages is a Stream that follows nextCursor and reads only what is pulled",
    () => {
      const seen: string[] = [];
      const layer = layerFor(
        (url) =>
          Response.json(
            url.searchParams.get("cursor") === "c2"
              ? page("b", "c3")
              : page("a", "c2")
          ),
        seen
      );
      return Effect.gen(function* () {
        const teak = yield* TeakClient;
        const pages = yield* Stream.runCollect(
          teak.cards.pages({ limit: 1 }).pipe(Stream.take(2))
        );
        expect(pages.map((one) => one.items[0]?.id)).toEqual(["a", "b"]);
        expect(seen).toEqual([
          "GET /v1/cards?limit=1",
          "GET /v1/cards?limit=1&cursor=c2",
        ]);
      }).pipe(Effect.provide(layer));
    }
  );

  it.effect("tags.waitFor polls on the clock until the change finishes", () => {
    const operation = (status: TagOperation["status"]) =>
      ({
        id: "op_1",
        kind: "rename",
        status,
        updatedAt: Date.now(),
      }) as unknown as TagOperation;
    let reads = 0;
    const layer = layerFor(() => {
      reads += 1;
      return Response.json(operation(reads >= 2 ? "completed" : "running"));
    });
    return Effect.gen(function* () {
      const teak = yield* TeakClient;
      const fiber = yield* teak.tags
        .waitFor(operation("running"))
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("250 millis");
      yield* TestClock.adjust("500 millis");
      const done = yield* Fiber.join(fiber);
      expect(done.status).toBe("completed");
      expect(reads).toBe(2);
    }).pipe(Effect.provide(layer));
  });

  it.effect("a wait past its timeout fails with TIMEOUT", () =>
    Effect.gen(function* () {
      const teak = yield* TeakClient;
      const fiber = yield* teak.exports
        .waitFor({ timeoutMs: 1000 })
        .pipe(Effect.flip, Effect.forkChild);
      yield* TestClock.adjust("2 seconds");
      const error = yield* Fiber.join(fiber);
      expect(error).toBeInstanceOf(TeakApiError);
      expect(error.code).toBe("TIMEOUT");
    }).pipe(
      Effect.provide(
        layerFor(() =>
          Response.json({
            canStartNew: false,
            job: { id: "e", status: "running" },
          })
        )
      )
    )
  );
});
