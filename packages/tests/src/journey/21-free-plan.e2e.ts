import type { V1Refused } from "@teak/api/client";
import { FREE_TIER_LIMIT } from "@teak/shared/constants";
import { Effect } from "effect";
import { TestAccount, until, V1, withAccount } from "../effect";
import { seedScenario } from "../helpers/seed";
import { expect } from "../helpers/test";

// The free plan's 200 cards, counted from the cards themselves: past the
// cap nothing new saves or comes back from Trash, and trashing cards frees
// room at once.

const suite = withAccount("free-plan");

const me = Effect.gen(function* () {
  const v1 = yield* V1;
  const { data } = yield* v1.call("getMe", {});
  return data;
});

/** The code a call refused with; fails if it went through. */
const refusalCode = <A, E, R>(call: Effect.Effect<A, E | V1Refused, R>) =>
  call.pipe(
    Effect.flip,
    Effect.map((error) => {
      const refused = error as V1Refused;
      expect(refused._tag).toBe("V1Refused");
      expect(refused.status).toBe(400);
      return (JSON.parse(refused.text) as { code: string }).code;
    })
  );

suite.test(
  "the free plan stops at its card limit and counts Trash out",
  { timeout: 180_000 },
  Effect.gen(function* () {
    const v1 = yield* V1;
    const account = yield* TestAccount;
    const save = (content: string) =>
      v1.call("createCard", { payload: { content } });
    yield* until(
      "onboarding to finish",
      me,
      (data) => data.setupStartedAt === null,
      {
        timeout: "60 seconds",
      }
    );
    const onboarding = (yield* me).cardCount ?? 0;
    // 200 cards saved over ten years, 4 of them in Trash, past the cap.
    yield* Effect.promise(() => seedScenario(account.email, "ordering"));
    const full = yield* me;
    expect(full.cardCount).toBe(onboarding + 196);
    expect(full.cardCount).toBeGreaterThan(FREE_TIER_LIMIT);
    expect(full.canCreateCard).toBe(false);
    expect(yield* refusalCode(save("one past the cap"))).toBe(
      "CARD_LIMIT_REACHED"
    );

    const library = yield* v1.call("listCards", {
      query: { tag: "scenario-ordering", limit: 50 },
    });
    const over = (full.cardCount ?? 0) - FREE_TIER_LIMIT + 1;
    const trashed = library.items.slice(0, over).map((card) => card.id);
    const bulk = yield* v1.call("bulkCards", {
      payload: {
        operation: "delete",
        items: trashed.map((cardId) => ({ cardId })),
      },
    });
    expect(bulk.summary).toMatchObject({ failed: 0 });
    expect(yield* me).toMatchObject({
      cardCount: FREE_TIER_LIMIT - 1,
      canCreateCard: true,
    });

    yield* save("the last card that fits");
    expect(yield* me).toMatchObject({
      cardCount: FREE_TIER_LIMIT,
      canCreateCard: false,
    });
    expect(
      yield* refusalCode(
        v1.call("restoreCard", { params: { cardId: trashed[0] as string } })
      )
    ).toBe("CARD_LIMIT_REACHED");
    expect(yield* refusalCode(save("one more"))).toBe("CARD_LIMIT_REACHED");
  })
);
