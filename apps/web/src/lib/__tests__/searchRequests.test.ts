import { afterAll, afterEach, beforeEach, expect, jest, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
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
const settle = async () => {
  for (let turn = 0; turn < 3; turn += 1) {
    await new Promise((resolve) => realSetTimeout(resolve, 0));
    await transport.settle();
  }
};

beforeEach(async () => {
  jest.useFakeTimers();
  answers = [];
  transport = await createAppTransport();
  transport.onCall(
    () =>
      new Promise((resolve, reject) => {
        answers.push({
          reject,
          resolve: (outcome) => resolve({ outcome }),
        });
      })
  );
});

afterEach(() => {
  for (const hide of hides) {
    hide();
  }
  hides = [];
  jest.useRealTimers();
});

/** Shows an Atom, and reads it as it is now. */
const show = async <A>(atom: Atom.Atom<A>) => {
  const { registry } = transport.client;
  hides.push(registry.mount(atom));
  await settle();
  return () => registry.get(atom);
};
const answer = async (send: () => void) => {
  send();
  await settle();
};
const pass = async (ms: number) => {
  jest.advanceTimersByTime(ms);
  await settle();
};

test("matches by meaning wait for the answer, then for its cards", async () => {
  const meaning = await show(meaningAtom({ searchQuery: "cozy nook" }));
  expect(transport.calls.map(({ args }) => args)).toEqual([
    { body: { q: "cozy nook" } },
  ]);
  await pass(2500);
  expect(meaning().isPending).toBe(true);
  await answer(() => answers[0]?.resolve("ok"));
  expect(meaning()).toEqual({ isPending: true, outcome: "ok" });
  await pass(SEMANTIC_RESULTS_LAND_MS);
  expect(meaning().isPending).toBe(false);
});

test("stops waiting for a meaning that never comes", async () => {
  const meaning = await show(meaningAtom({ searchQuery: "cozy nook" }));
  await pass(SEMANTIC_EMPTY_STATE_WAIT_MS);
  expect(meaning().isPending).toBe(false);
});

test("an older search's answer leaves the newer one alone", async () => {
  await show(meaningAtom({ searchQuery: "first search" }));
  const second = await show(meaningAtom({ searchQuery: "second search" }));
  await answer(() => answers[0]?.resolve("ok"));
  expect(second()).toEqual({ isPending: true, outcome: null });
  await answer(() => answers[1]?.reject(new Error("unavailable")));
  expect(second()).toEqual({ isPending: false, outcome: "unavailable" });
});

test("asks for nothing without a search", async () => {
  const meaning = await show(meaningAtom(null));
  const ranking = await show(rankingAtom(null));
  expect(transport.calls).toEqual([]);
  expect(meaning().isPending).toBe(false);
  expect(ranking().holding).toBe(false);
});

const best = { searchQuery: "lentil soup", sort: "relevance" } as const;

test("Best match holds, then orders by scores that arrive in time", async () => {
  const ranking = await show(rankingAtom(best));
  expect(ranking()).toEqual({ holding: true, useRelevanceScores: false });
  expect(transport.calls[0]?.args).toEqual({
    body: { q: "lentil soup", sort: "relevance" },
  });
  await answer(() => answers[0]?.resolve("ok"));
  expect(ranking()).toEqual({ holding: false, useRelevanceScores: true });
});

test("late scores never reorder the search", async () => {
  const ranking = await show(rankingAtom(best));
  await pass(400);
  expect(ranking()).toEqual({ holding: false, useRelevanceScores: false });
  await answer(() => answers[0]?.resolve("ok"));
  expect(ranking()).toEqual({ holding: false, useRelevanceScores: false });
});

test.each(["rate_limited", "unavailable", "skipped"])(
  "a %s answer keeps the unscored order",
  async (outcome) => {
    const ranking = await show(rankingAtom(best));
    await answer(() => answers[0]?.resolve(outcome));
    expect(ranking()).toEqual({ holding: false, useRelevanceScores: false });
  }
);

test("another filter on the same words asks again", async () => {
  await show(rankingAtom(best));
  await answer(() => answers[0]?.resolve("ok"));
  const narrowed = await show(rankingAtom({ ...best, types: ["link"] }));
  expect(transport.calls).toHaveLength(2);
  expect(narrowed().holding).toBe(true);
});
