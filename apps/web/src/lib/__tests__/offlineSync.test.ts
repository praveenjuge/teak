import { afterEach, describe, expect, test } from "bun:test";
import type { SyncEvent } from "@teak/api/sync";
import { Effect } from "effect";
import { offlineCapable, setOfflineJournal } from "../offlineSync";
import { V1Failed, V1Refusal } from "../v1Errors";

const event: SyncEvent = {
  event: "CardFavoriteSet",
  payload: { cardId: "c1", isFavorited: true },
};

const unreachable = new V1Failed({
  message: "Failed to fetch",
  operationId: "setCardFavorite",
});

const refused = new V1Refusal({
  code: "NOT_FOUND",
  details: {},
  message: "Card not found",
  operationId: "setCardFavorite",
  status: 404,
});

let close: () => void = () => undefined;
afterEach(() => close());

const journaling = () => {
  const written: SyncEvent[] = [];
  close = setOfflineJournal({
    write: (entry) => Effect.sync(() => void written.push(entry)),
  });
  return written;
};

const run = <A>(effect: Effect.Effect<A, unknown>) =>
  Effect.runPromise(Effect.result(effect));

describe("offline-capable writes", () => {
  test("a write that never reached Teak waits in the journal", async () => {
    const written = journaling();
    const answer = await run(
      offlineCapable(event, Effect.fail(unreachable), "queued")
    );
    expect(answer._tag).toBe("Success");
    expect(written).toEqual([event]);
  });

  test("a refusal stays a refusal, and nothing is journaled", async () => {
    const written = journaling();
    const answer = await run(
      offlineCapable(event, Effect.fail(refused), "queued")
    );
    expect(answer._tag).toBe("Failure");
    expect(written).toEqual([]);
  });

  test("a save that may have landed isn't journaled after trying", async () => {
    const written = journaling();
    const answer = await run(
      offlineCapable(event, Effect.fail(unreachable), "queued", {
        whenUnreachable: false,
      })
    );
    expect(answer._tag).toBe("Failure");
    expect(written).toEqual([]);
  });

  test("without a journal the write fails as it would have", async () => {
    const answer = await run(
      offlineCapable(event, Effect.fail(unreachable), "queued")
    );
    expect(answer._tag).toBe("Failure");
  });

  test("a journal that can't write leaves the original failure", async () => {
    close = setOfflineJournal({ write: () => Effect.fail("blocked") });
    const answer = await run(
      offlineCapable(event, Effect.fail(unreachable), "queued")
    );
    expect(answer._tag === "Failure" && answer.failure).toBe(unreachable);
  });
});
