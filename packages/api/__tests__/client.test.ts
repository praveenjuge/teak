import { describe, expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect, Exit } from "effect";
import { FetchHttpClient } from "effect/http";
import {
  makeV1Client,
  V1AnswerDrift,
  V1Bearer,
  V1Headers,
  type V1Refused,
} from "../src/client";

interface Sent {
  body: string;
  headers: Record<string, string>;
  method: string;
  url: string;
}

const run = Effect.fnUntraced(function* <A, E>(
  answer: (request: Request) => Response,
  use: (
    client: Effect.Success<ReturnType<typeof makeV1Client>>
  ) => Effect.Effect<A, E>
) {
  const sent: Sent[] = [];
  const fakeFetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const request = new Request(input, init);
        sent.push({
          body: yield* Effect.promise(() => request.clone().text()),
          headers: Object.fromEntries(request.headers),
          method: request.method,
          url: request.url,
        });
        return answer(request);
      })
    )) as typeof fetch;
  const exit = yield* Effect.promise(() =>
    Effect.runPromiseExit(
      makeV1Client({ baseUrl: "https://teak.test/api" }).pipe(
        Effect.flatMap(use),
        Effect.provide(FetchHttpClient.layer),
        Effect.provideService(FetchHttpClient.Fetch, fakeFetch),
        Effect.provideService(V1Bearer, "teak_key")
      )
    )
  );
  return { exit, sent };
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const card = {
  id: "c1",
  content: "hello",
};

describe("makeV1Client", () => {
  it.live("encodes the query from typed values and sends the bearer", () =>
    Effect.gen(function* () {
      const { exit, sent } = yield* run(
        () =>
          json(200, {
            items: [],
            pageInfo: { hasMore: false, nextCursor: null },
          }),
        (client) =>
          client.call("listCards", {
            query: {
              q: "soup",
              limit: 20,
              hex: ["ff0000", "00ff00"],
              favorited: true,
            },
          })
      );
      expect(Exit.isSuccess(exit)).toBe(true);
      expect(sent[0]?.method).toBe("GET");
      const url = new URL(sent[0]?.url ?? "");
      expect(url.pathname).toBe("/api/v1/cards");
      expect(url.searchParams.get("q")).toBe("soup");
      expect(url.searchParams.get("limit")).toBe("20");
      expect(url.searchParams.getAll("hex")).toEqual(["ff0000", "00ff00"]);
      expect(url.searchParams.get("favorited")).toBe("true");
      expect(sent[0]?.headers.authorization).toBe("Bearer teak_key");
    })
  );

  it.live("fills path parameters and sends the scope's headers", () =>
    Effect.gen(function* () {
      const { sent } = yield* run(
        () => new Response(null, { status: 204 }),
        (client) =>
          client
            .call("deleteHighlight", { params: { highlightId: "h 1" } })
            .pipe(
              Effect.provideService(V1Headers, {
                "Idempotency-Key": "k1",
                "User-Agent": "teak-test",
              })
            )
      );
      expect(sent[0]?.method).toBe("DELETE");
      expect(new URL(sent[0]?.url ?? "").pathname).toBe(
        "/api/v1/highlights/h%201"
      );
      expect(sent[0]?.headers["idempotency-key"]).toBe("k1");
      expect(sent[0]?.headers["user-agent"]).toBe("teak-test");
    })
  );

  it.live("leaves judging the input to the API", () =>
    Effect.gen(function* () {
      const tags = Array.from({ length: 80 }, (_, index) => ` tag${index} `);
      const { exit, sent } = yield* run(
        () => json(400, { code: "INVALID_INPUT", error: "Too many tags" }),
        (client) =>
          client.call("createCard", { payload: { content: "x", tags } })
      );
      expect(JSON.parse(sent[0]?.body ?? "{}").tags).toEqual(tags);
      expect(Exit.isFailure(exit)).toBe(true);
      const error = Exit.isFailure(exit)
        ? (exit.cause.reasons[0] as { error: V1Refused }).error
        : null;
      expect(error?._tag).toBe("V1Refused");
      expect(error?.status).toBe(400);
      expect(JSON.parse(error?.text ?? "{}").error).toBe("Too many tags");
    })
  );

  it.live("an answer the contract doesn't describe comes back as sent", () =>
    Effect.gen(function* () {
      const drift: string[] = [];
      const odd = { ...card, brandNewField: 1 };
      const { exit } = yield* run(
        () => json(200, odd),
        (client) =>
          client
            .call("getCard", { params: { cardId: "c1" } })
            .pipe(
              Effect.provideService(V1AnswerDrift, (id, problem) =>
                drift.push(`${id}: ${problem}`)
              )
            )
      );
      expect(Exit.isSuccess(exit) ? exit.value : null).toEqual(odd as never);
      expect(drift.length).toBe(1);
      expect(drift[0]).toStartWith("getCard: ");
    })
  );

  it.live("a 2xx status the contract doesn't name comes back as sent", () =>
    Effect.gen(function* () {
      const drift: string[] = [];
      const created = { appUrl: null, cardId: "c1", status: "created" };
      const { exit } = yield* run(
        () => json(201, created),
        (client) =>
          client
            .call("createCard", { payload: { content: "hello" } })
            .pipe(
              Effect.provideService(V1AnswerDrift, (id, problem) =>
                drift.push(`${id}: ${problem}`)
              )
            )
      );
      expect(Exit.isSuccess(exit) ? exit.value : exit).toEqual(
        created as never
      );
      expect(drift).toEqual(["createCard: status 201 isn't in the contract"]);
    })
  );

  it.live(
    "a grid page keeps the web app's tile text, which isn't in the contract",
    () =>
      Effect.gen(function* () {
        const drift: string[] = [];
        const tile = {
          aiTags: [],
          appUrl: "https://teak.test/app/card/c1",
          createdAt: 1,
          id: "c1",
          isArchived: false,
          isFavorited: false,
          tags: [],
          title: "Groceries",
          type: "text",
          updatedAt: 1,
        };
        const page = {
          items: [
            { ...tile, tileText: { heading: "Groceries", body: "Oat milk" } },
            { ...tile, id: "c2" },
          ],
          pageInfo: { hasMore: false, nextCursor: null },
        };
        const { exit } = yield* run(
          () => json(200, page),
          (client) =>
            client
              .call("listLibraryCards", { query: { gridPreview: true } })
              .pipe(
                Effect.provideService(V1AnswerDrift, (id, problem) =>
                  drift.push(`${id}: ${problem}`)
                )
              )
        );
        expect(drift).toEqual([]);
        expect(Exit.isSuccess(exit) ? exit.value : exit).toEqual(page as never);
      })
  );

  it.live("a body that isn't JSON is unreadable", () =>
    Effect.gen(function* () {
      const { exit } = yield* run(
        () => new Response("<html>", { status: 200 }),
        (client) => client.call("getMe", {})
      );
      const error = Exit.isFailure(exit)
        ? (exit.cause.reasons[0] as { error: { _tag: string } }).error
        : null;
      expect(error?._tag).toBe("V1AnswerUnreadable");
    })
  );
});

it.live("sends no trace headers, which CORS would refuse", () =>
  Effect.gen(function* () {
    const { sent } = yield* run(
      () =>
        json(200, { data: { id: "u1", email: "a@example.com", locale: "en" } }),
      (client) => client.call("getMe", {})
    );
    expect(Object.keys(sent[0]?.headers ?? {}).sort()).toEqual([
      "authorization",
    ]);
  })
);
