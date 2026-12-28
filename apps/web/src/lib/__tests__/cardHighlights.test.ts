import { describe, expect, test } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Deferred, Effect, Fiber } from "effect";
import { refused } from "@/__tests__/helpers/v1Refusal";
import {
  type CardHighlight,
  createPendingHighlightIds,
  findOpenHighlight,
  highlightProblem,
  optimisticHighlightId,
  undoRemovalInput,
  withNewHighlight,
} from "../cardHighlights";

const TEXT = "abcdefghijklmnopqrstuvwxyz";

const row = (
  id: string,
  start: number,
  end: number,
  fields: Partial<CardHighlight> = {}
): CardHighlight => ({
  anchored: true,
  articleKey: null,
  cardId: "card_1",
  createdAt: Number(id.slice(1)),
  end,
  id,
  note: null,
  prefix: null,
  quote: TEXT.slice(start, end),
  source: "reader",
  start,
  suffix: null,
  updatedAt: 1,
  ...fields,
});

const span = (start: number, end: number, note?: string) => ({
  articleKey: "article",
  start,
  end,
  quote: TEXT.slice(start, end),
  ...(note ? { note } : {}),
});

const stamp = { cardId: "card_1", id: "temp", now: 99 };

describe("withNewHighlight", () => {
  test("adds a new highlight in article order", () => {
    const { list, merged } = withNewHighlight(
      [row("h1", 10, 12)],
      span(2, 4, "note"),
      stamp
    );
    expect(merged).toBe(false);
    expect(list.map((item) => [item.id, item.quote, item.note])).toEqual([
      ["temp", "cd", "note"],
      ["h1", "kl", null],
    ]);
  });

  test("the same passage again changes nothing", () => {
    const list = [row("h1", 2, 4)];
    expect(withNewHighlight(list, span(2, 4), stamp)).toEqual({
      list,
      merged: false,
    });
  });

  test("merges every highlight it overlaps into the oldest, keeping the first note", () => {
    const { list, merged } = withNewHighlight(
      [
        row("h2", 0, 3, { note: "newer" }),
        row("h1", 6, 9, { note: "older" }),
        row("h3", 20, 22),
      ],
      span(2, 7, "typed"),
      stamp
    );
    expect(merged).toBe(true);
    expect(list.map((item) => [item.id, item.quote, item.note])).toEqual([
      ["h1", "abcdefghi", "older"],
      ["h3", "uv", null],
    ]);
  });

  test("leaves highlights waiting for the article alone", () => {
    const waiting = row("h1", 0, 0, {
      anchored: false,
      end: null,
      start: null,
      quote: "abc",
    });
    const { list, merged } = withNewHighlight([waiting], span(0, 3), stamp);
    expect(merged).toBe(false);
    expect(list).toHaveLength(2);
    expect(list.at(-1)).toBe(waiting);
  });
});

describe("highlightProblem", () => {
  test.each([
    [{ code: "RATE_LIMITED", message: "x" }, "rateLimited"],
    [{ code: "HIGHLIGHT_LIMIT", message: "x" }, "limit"],
    [{ code: "NO_ARTICLE", message: "x" }, "noArticle"],
    [
      {
        code: "INVALID_INPUT",
        message: "Highlights can be up to 5,000 characters",
      },
      "tooLong",
    ],
    [{ code: "INVALID_INPUT", message: "Highlight some text" }, "failed"],
  ])("%j is %s", (data, problem) => {
    expect(highlightProblem(refused(data))).toBe(problem as never);
  });

  test("anything else failed", () => {
    expect(highlightProblem(new Error("offline"))).toBe("failed");
  });
});

describe("undoRemovalInput", () => {
  test("makes the passage again in the article it was made in, note and all", () => {
    expect(
      undoRemovalInput(
        row("h1", 2, 5, {
          articleKey: "users/u/cards/card_1/article-text/r1-a.md",
          note: "why",
          prefix: "ab",
          suffix: "fg",
        })
      )
    ).toEqual({
      articleKey: "users/u/cards/card_1/article-text/r1-a.md",
      end: 5,
      note: "why",
      prefix: "ab",
      quote: "cde",
      start: 2,
      suffix: "fg",
    });
  });

  test("a highlight waiting for its article, or with no article, can't come back", () => {
    expect(
      undoRemovalInput(row("h1", 2, 5, { anchored: false, articleKey: "key" }))
    ).toBeNull();
    expect(undoRemovalInput(row("h2", 2, 5))).toBeNull();
  });
});

describe("createPendingHighlightIds", () => {
  it.live(
    "a highlight still being saved gets its real id once the save returns",
    () =>
      Effect.gen(function* () {
        const ids = createPendingHighlightIds();
        const tempId = optimisticHighlightId({ start: 2, end: 5 });
        const saved = Effect.runSync(Deferred.make<{ id: string }>());
        const saving = Effect.runFork(ids.track(tempId, Deferred.await(saved)));

        const resolved = Effect.runPromise(ids.resolve(tempId));
        Deferred.doneUnsafe(saved, Effect.succeed({ id: "real_1" }));
        expect(yield* Effect.promise(() => resolved)).toBe("real_1");
        yield* Fiber.join(saving);
        expect(yield* ids.resolve("real_2")).toBe("real_2");
      })
  );

  it.live(
    "a save that failed, or an unknown temporary id, resolves to nothing",
    () =>
      Effect.gen(function* () {
        const ids = createPendingHighlightIds();
        yield* Effect.exit(
          ids.track(
            optimisticHighlightId({ start: 2, end: 5 }),
            Effect.fail(new Error("refused"))
          )
        );
        expect(
          yield* ids.resolve(optimisticHighlightId({ start: 2, end: 5 }))
        ).toBeNull();
        expect(
          yield* ids.resolve(optimisticHighlightId({ start: 7, end: 9 }))
        ).toBeNull();
      })
  );
});

describe("optimisticHighlightId", () => {
  test("names a new highlight by its passage, so a replayed update keeps the id", () => {
    const span = { start: 2, end: 5 };
    expect(optimisticHighlightId(span)).toBe(optimisticHighlightId(span));
    expect(optimisticHighlightId({ start: 2, end: 6 })).not.toBe(
      optimisticHighlightId(span)
    );
  });
});

describe("findOpenHighlight", () => {
  const opened = { id: "optimistic-2-4", start: 2, end: 4 };

  test("finds the open highlight by its id", () => {
    const list = [row("h1", 10, 12), row("optimistic-2-4", 2, 4)];
    expect(findOpenHighlight(list, opened)?.id).toBe("optimistic-2-4");
  });

  test("keeps the note open when the server's row replaces the temporary one", () => {
    const list = [row("h1", 10, 12), row("h9", 2, 4)];
    expect(findOpenHighlight(list, opened)?.id).toBe("h9");
  });

  test("finds the row a save merged the highlight into", () => {
    expect(findOpenHighlight([row("h9", 0, 6)], opened)?.id).toBe("h9");
  });

  test("does not select an unanchored row just because its id matches", () => {
    const list = [row("optimistic-2-4", 2, 4, { anchored: false })];
    expect(findOpenHighlight(list, opened)).toBeUndefined();
  });

  test("closes when the text is no longer highlighted, and when nothing is open", () => {
    expect(findOpenHighlight([row("h1", 10, 12)], opened)).toBeUndefined();
    expect(findOpenHighlight([row("h1", 2, 4)], null)).toBeUndefined();
    expect(
      findOpenHighlight([row("h1", 2, 4, { anchored: false })], opened)
    ).toBeUndefined();
  });
});
