import { expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Deferred, Effect, Fiber } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { createAppTransport } from "@/__tests__/helpers/appTransport";

const transport = await createAppTransport();
const { StoreService } = await import("../appStore/ui");
const { HighlightWriter } = await import("../highlightWriter");
const { cardQueries } = await import("../queries/cards");

it.live("shows a highlight made before the card's list has loaded", () =>
  Effect.gen(function* () {
    const { client } = transport;
    const list = cardQueries.highlights({ cardId: "card_1" });
    const stop = client.observe(client.entry(list.queryKey, list));
    const saving = yield* Deferred.make<unknown, Error>();
    transport.onCall(() => Deferred.await(saving));
    const quotes = () =>
      client.getQueryData(list.queryKey)?.items.map(({ quote }) => quote);

    const { create } = yield* HighlightWriter;
    const created = yield* Effect.forkChild(
      create("card_1", {
        articleKey: "article",
        end: 4,
        quote: "cd",
        start: 2,
      }),
      { startImmediately: true }
    );
    expect(quotes()).toEqual(["cd"]);

    // It wasn't saved, so the list is unread again, not empty.
    yield* Deferred.fail(saving, new Error("offline"));
    yield* transport.settle();
    expect(quotes()).toBeUndefined();
    stop();
    yield* Fiber.interrupt(created);
  }).pipe(
    Effect.provide(HighlightWriter.layer),
    Effect.provideService(StoreService, transport.client),
    Effect.provideService(AtomRegistry.AtomRegistry, transport.client.registry)
  )
);
