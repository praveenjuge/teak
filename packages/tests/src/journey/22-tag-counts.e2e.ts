import { Effect } from "effect";
import { scopedCard, until, V1, withAccount } from "../effect";
import { expect } from "../helpers/test";

// Tag counts come from the cards as they are now: an edit, Archive or a
// rename moves them in the same request, with no summary to wait for.

const suite = withAccount("tag-counts");

const tagCounts = Effect.gen(function* () {
  const v1 = yield* V1;
  const { items } = yield* v1.call("listTags", {});
  return Object.fromEntries(
    items
      .filter((item) => item.name.startsWith("tc-"))
      .map((item) => [item.name, item.count])
  );
});

const expectCounts = (counts: Record<string, number>) =>
  Effect.map(tagCounts, (actual) => expect(actual).toEqual(counts));

suite.test(
  "tag counts follow every card change and a rename",
  { timeout: 120_000 },
  Effect.gen(function* () {
    const v1 = yield* V1;
    const [first, second, third] = yield* Effect.forEach(
      [
        ["tc first", ["TC-Travel", "tc-food"]],
        ["tc second", ["tc-travel"]],
        ["tc third", ["tc-food"]],
      ] as const,
      ([content, tags]) =>
        Effect.map(
          scopedCard({ payload: { content, tags: [...tags] } }),
          (card) => card.cardId
        )
    );
    yield* expectCounts({ "tc-travel": 2, "tc-food": 2 });

    const card = (cardId: string) => ({ params: { cardId } });
    yield* v1.call("updateCard", {
      ...card(first),
      payload: { tags: ["tc-food"] },
    });
    yield* expectCounts({ "tc-food": 2, "tc-travel": 1 });

    yield* v1.call("updateCard", {
      ...card(third),
      payload: { isArchived: true },
    });
    yield* expectCounts({ "tc-food": 1, "tc-travel": 1 });
    const tagged = yield* v1.call("listCards", { query: { tag: "tc-food" } });
    expect(tagged.items.map((item) => item.id)).toEqual([first]);

    yield* v1.call("deleteCard", { ...card(second), query: {} });
    yield* expectCounts({ "tc-food": 1 });
    yield* v1.call("restoreCard", card(second));
    yield* expectCounts({ "tc-food": 1, "tc-travel": 1 });

    const started = yield* v1.send("POST", "/v1/tags/rename", {
      body: { from: "tc-food", to: "tc-meals" },
    });
    expect(started.status).toBe(202);
    const { operationId } = started.body as { operationId: string };
    yield* until(
      "the tag rename",
      v1.call("getTagOperation", { params: { operationId } }),
      (operation) => operation.status === "completed",
      { timeout: "30 seconds" }
    );
    yield* expectCounts({ "tc-meals": 1, "tc-travel": 1 });
    const renamed = yield* v1.call("getCard", card(third));
    expect(renamed.tags).toEqual(["tc-meals"]);
  })
);
