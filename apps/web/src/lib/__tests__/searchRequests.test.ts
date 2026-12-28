import { afterAll, afterEach, beforeEach, expect, jest, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it, runTest } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type * as Atom from "effect/reactivity/Atom";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const {
  meaningAtom,
  rankingAtom,
  SEMANTIC_EMPTY_STATE_WAIT_MS,
  SEMANTIC_RESULTS_LAND_MS,
} = await import("../searchRequests");
afterAll(() => GlobalRegistrator.unregister());

interface Answer {
  reject: (error: Error) => void;
  resolve: (outcome: string) => void;
}
let answers: Answer[] = [];
let hides: (() => void)[] = [];
let transport: Awaited<ReturnType<typeof createAppTransport>>;
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
/** Lets Effects run too: they take turns on a clock the tests don't fake. */
const settle = Effect.fnUntraced(function* () {
  for (let turn = 0; turn < 3; turn += 1) {
    yield* Effect.promise(
      () => new Promise((resolve) => realSetTimeout(resolve, 0))
    );
    yield* transport.settle();
  }
});

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      jest.useFakeTimers();
      answers = [];
      transport = yield* Effect.promise(() => createAppTransport());
      transport.onCall(
        () =>
          new Promise((resolve, reject) => {
            answers.push({
              reject,
              resolve: (outcome) => resolve({ outcome }),
            });
          })
      );
    })
  )
);

afterEach(() => {
  for (const hide of hides) {
    hide();
  }
  hides = [];
  jest.useRealTimers();
});

/** Shows an Atom, and reads it as it is now. */
const show = Effect.fnUntraced(function* <A>(atom: Atom.Atom<A>) {
  const { registry } = transport.client;
  hides.push(registry.mount(atom));
  yield* settle();
  return () => registry.get(atom);
});
const answer = Effect.fnUntraced(function* (send: () => void) {
  send();
  yield* settle();
});
const pass = Effect.fnUntraced(function* (ms: number) {
  jest.advanceTimersByTime(ms);
  yield* settle();
});

it.live("matches by meaning wait for the answer, then for its cards", () =>
  Effect.gen(function* () {
    const meaning = yield* show(meaningAtom({ searchQuery: "cozy nook" }));
    expect(transport.calls.map(({ args }) => args)).toEqual([
      { body: { q: "cozy nook" } },
    ]);
    yield* pass(2500);
    expect(meaning().isPending).toBe(true);
    yield* answer(() => answers[0]?.resolve("ok"));
    expect(meaning()).toEqual({ isPending: true, outcome: "ok" });
    yield* pass(SEMANTIC_RESULTS_LAND_MS);
    expect(meaning().isPending).toBe(false);
  })
);

it.live("stops waiting for a meaning that never comes", () =>
  Effect.gen(function* () {
    const meaning = yield* show(meaningAtom({ searchQuery: "cozy nook" }));
    yield* pass(SEMANTIC_EMPTY_STATE_WAIT_MS);
    expect(meaning().isPending).toBe(false);
  })
);

it.live("an older search's answer leaves the newer one alone", () =>
  Effect.gen(function* () {
    yield* show(meaningAtom({ searchQuery: "first search" }));
    const second = yield* show(meaningAtom({ searchQuery: "second search" }));
    yield* answer(() => answers[0]?.resolve("ok"));
    expect(second()).toEqual({ isPending: true, outcome: null });
    yield* answer(() => answers[1]?.reject(new Error("unavailable")));
    expect(second()).toEqual({ isPending: false, outcome: "unavailable" });
  })
);

it.live("asks for nothing without a search", () =>
  Effect.gen(function* () {
    const meaning = yield* show(meaningAtom(null));
    const ranking = yield* show(rankingAtom(null));
    expect(transport.calls).toEqual([]);
    expect(meaning().isPending).toBe(false);
    expect(ranking().holding).toBe(false);
  })
);

const best = { searchQuery: "lentil soup", sort: "relevance" } as const;

it.live("Best match holds, then orders by scores that arrive in time", () =>
  Effect.gen(function* () {
    const ranking = yield* show(rankingAtom(best));
    expect(ranking()).toEqual({ holding: true, useRelevanceScores: false });
    expect(transport.calls[0]?.args).toEqual({
      body: { q: "lentil soup", sort: "relevance" },
    });
    yield* answer(() => answers[0]?.resolve("ok"));
    expect(ranking()).toEqual({ holding: false, useRelevanceScores: true });
  })
);

it.live("late scores never reorder the search", () =>
  Effect.gen(function* () {
    const ranking = yield* show(rankingAtom(best));
    yield* pass(400);
    expect(ranking()).toEqual({ holding: false, useRelevanceScores: false });
    yield* answer(() => answers[0]?.resolve("ok"));
    expect(ranking()).toEqual({ holding: false, useRelevanceScores: false });
  })
);

test.each(["rate_limited", "unavailable", "skipped"])(
  "a %s answer keeps the unscored order",
  (outcome) =>
    runTest(
      Effect.scoped(
        Effect.gen(function* () {
          const ranking = yield* show(rankingAtom(best));
          yield* answer(() => answers[0]?.resolve(outcome));
          expect(ranking()).toEqual({
            holding: false,
            useRelevanceScores: false,
          });
        })
      )
    )
);

it.live("another filter on the same words asks again", () =>
  Effect.gen(function* () {
    yield* show(rankingAtom(best));
    yield* answer(() => answers[0]?.resolve("ok"));
    const narrowed = yield* show(rankingAtom({ ...best, types: ["link"] }));
    expect(transport.calls).toHaveLength(2);
    expect(narrowed().holding).toBe(true);
  })
);
