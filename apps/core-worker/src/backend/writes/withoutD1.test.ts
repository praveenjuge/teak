import { beforeEach, describe, expect, it } from "@teak/effect-test";
import { Effect } from "effect";
import { testGlobal } from "../test/storage";
import { type Scenario, scenario, userDoc } from "../test/vaultScenario";
import { type WatchedD1, watchedD1 } from "../test/watchedD1";
import { writeV1 } from "../test/writeCalls";

// D1 can be a continent away from the vault, so an everyday edit must not
// wait for it, nor stop when it is down. A write that starts asking D1 again
// fails here first.

let world: Scenario;
let d1: WatchedD1;
let cardId: string;

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
      d1 = watchedD1(world.d1);
      const global = testGlobal(d1.binding);
      world.stores.global = global;
      world.writeStores.global = global;
      // The vault's first write reads its account from D1.
      const saved = yield* writeV1(world, "createCard", {
        body: { content: "A note" },
      });
      ({ cardId } = saved.body);
      d1.asked = 0;
    })
  )
);

const EDITS = [
  ["createCard", { content: "Another note" }],
  ["updateCard", { notes: "Edited" }],
  ["setCardFavorite", { isFavorited: true }],
  ["setCardPinned", { isPinned: true }],
  ["deleteCard", undefined],
  ["createFolder", { name: "Reading" }],
] as const;

describe("an everyday write", () => {
  for (const [operationId, body] of EDITS) {
    it.live(`${operationId} asks D1 nothing, and works while it is down`, () =>
      Effect.gen(function* () {
        d1.down = true;
        const answer = yield* writeV1(world, operationId, {
          body,
          params: { cardId },
        });
        expect(answer.status).toBeLessThan(300);
        expect(d1.asked).toBe(0);
      })
    );
  }
});
