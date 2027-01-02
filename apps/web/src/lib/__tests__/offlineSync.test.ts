import { afterEach, describe, expect } from "bun:test";
import type { SyncEvent } from "@teak/api/sync";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { setAppApiTokenSource } from "../appApi";
import { makeAppStore } from "../appQueryClient";
import { writeTo } from "../appStore/ui";
import { createNote } from "../cardMutations";
import { offlineCapable, setOfflineJournal } from "../offlineSync";
import { V1Failed, V1Refusal } from "../v1Errors";
import { dropWaitingEdits, waitingEdits } from "../waitingEdits";

Object.assign(import.meta.env, {
  VITE_PUBLIC_API_URL: "https://api.test.example/api",
});
setAppApiTokenSource(() => Effect.succeed("token"));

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
    waitingCards: Effect.succeed(0),
    write: (entry) => Effect.sync(() => void written.push(entry)),
  });
  return written;
};

const run = <A>(effect: Effect.Effect<A, unknown>) => Effect.result(effect);

describe("offline-capable writes", () => {
  it.live("a write that never reached Teak waits in the journal", () =>
    Effect.gen(function* () {
      const written = journaling();
      const answer = yield* run(
        offlineCapable(event, Effect.fail(unreachable), "queued")
      );
      expect(answer._tag).toBe("Success");
      expect(written).toEqual([event]);
    })
  );

  it.live("a write to several cards journals an entry for each", () =>
    Effect.gen(function* () {
      const written = journaling();
      const events: SyncEvent[] = ["c1", "c2"].map((cardId) => ({
        event: "CardTrashed",
        payload: { cardId },
      }));
      yield* offlineCapable(events, Effect.fail(unreachable), "queued");
      expect(written).toEqual(events);
    })
  );

  it.live("a refusal stays a refusal, and nothing is journaled", () =>
    Effect.gen(function* () {
      const written = journaling();
      const answer = yield* run(
        offlineCapable(event, Effect.fail(refused), "queued")
      );
      expect(answer._tag).toBe("Failure");
      expect(written).toEqual([]);
    })
  );

  it.live("an edit waits behind an earlier one of the same card", () =>
    Effect.gen(function* () {
      const written = journaling();
      const edit = (cardId: string) => ({
        edit: { cardIds: [cardId], edit: () => null },
      });
      const send = Effect.succeed("sent");
      const change = (cardId: string) =>
        offlineCapable(event, send, "queued", edit(cardId));
      yield* offlineCapable(
        event,
        Effect.fail(unreachable),
        "queued",
        edit("c1")
      );
      expect(yield* change("c1")).toBe("queued");
      expect(yield* change("c2")).toBe("sent");
      expect(written).toEqual([event, event]);
      dropWaitingEdits(waitingEdits());
      expect(yield* change("c1")).toBe("sent");
    })
  );

  it.live("without a journal the write fails as it would have", () =>
    Effect.gen(function* () {
      const answer = yield* run(
        offlineCapable(event, Effect.fail(unreachable), "queued")
      );
      expect(answer._tag).toBe("Failure");
    })
  );

  it.live("a journal that can't write leaves the original failure", () =>
    Effect.gen(function* () {
      close = setOfflineJournal({
        waitingCards: Effect.succeed(0),
        write: () => Effect.fail("blocked"),
      });
      const answer = yield* run(
        offlineCapable(event, Effect.fail(unreachable), "queued")
      );
      expect(answer._tag === "Failure" && answer.failure).toBe(unreachable);
    })
  );

  it.live("an offline link that is in Trash asks to be restored", () =>
    Effect.gen(function* () {
      const written = journaling();
      const store = yield* makeAppStore();
      const onLine = Object.getOwnPropertyDescriptor(navigator, "onLine");
      Object.defineProperty(navigator, "onLine", {
        configurable: true,
        value: false,
      });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          if (onLine) {
            Object.defineProperty(navigator, "onLine", onLine);
          } else {
            Reflect.deleteProperty(navigator, "onLine");
          }
        })
      );
      yield* writeTo(
        store,
        createNote
      )({
        content: "https://example.com",
        trashedDuplicate: "report",
      });
      expect(written).toMatchObject([
        {
          event: "CardSaved",
          payload: {
            card: {
              content: "https://example.com",
              trashedDuplicate: "restore",
            },
          },
        },
      ]);
    }).pipe(Effect.scoped)
  );

  it.live("a note whose answer never came syncs as the same save", () =>
    Effect.gen(function* () {
      const written = journaling();
      const store = yield* makeAppStore();
      const sent: Request[] = [];
      const realFetch = globalThis.fetch;
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          globalThis.fetch = realFetch;
        })
      );
      globalThis.fetch = ((input: string, init: RequestInit) => {
        sent.push(new Request(input, init));
        return Promise.reject(new TypeError("Failed to fetch"));
      }) as typeof fetch;
      const content = "Two words";
      yield* writeTo(
        store,
        createNote
      )({ content, trashedDuplicate: "report" });
      const [request] = sent;
      expect(written).toEqual([
        {
          event: "CardSaved",
          payload: {
            card: (yield* Effect.promise(() => request!.json())) as Record<
              string,
              unknown
            >,
            saveId: request!.headers.get("Idempotency-Key") ?? "no key",
          },
        },
      ]);
    }).pipe(Effect.scoped)
  );
});
