import { expect } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect, Fiber } from "effect";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const { detached } = await import("../appStore/ui");
const { makeCardRunner } = await import("../cardRunner");
const { makeTranslations } = await import("../i18n");
const { englishMessages } = await import("@teak/shared/i18n");
const { cardQueries } = await import("../queries/cards");

it.live("a second press right after the first takes the favorite back", () =>
  Effect.gen(function* () {
    const transport = yield* Effect.promise(() => createAppTransport());
    const { calls, client } = transport;
    transport.onCall(() => ({
      failedIds: [],
      results: [{ cardId: "card_1", status: "success" }],
    }));
    const card = {
      aiTags: [],
      content: "Words",
      createdAt: 1,
      id: "card_1",
      isFavorited: false,
      tags: [],
      type: "text",
      updatedAt: 1,
    };
    const list = cardQueries.search({}).queryKey;
    client.setQueryData(list, {
      pageParams: [undefined],
      pages: [
        { items: [card], pageInfo: { hasMore: false, nextCursor: null } },
      ],
    } as never);
    const runner = makeCardRunner(client, () =>
      makeTranslations({ locale: "en", messages: englishMessages })
    );
    const press = detached(runner.run("favorite", card as never));
    const presses = yield* Effect.all([
      Effect.forkChild(press),
      Effect.forkChild(press),
    ]);
    yield* Effect.sleep(20);
    const asked = calls.flatMap(
      ({ args }) => (args.body as { items: { isFavorited: boolean }[] }).items
    );
    expect(asked.map(({ isFavorited }) => isFavorited)).toEqual([true, false]);
    yield* Effect.forEach(presses, Fiber.interrupt);
  })
);
