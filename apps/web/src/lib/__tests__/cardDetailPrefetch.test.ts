import { expect, test } from "bun:test";
import { Effect } from "effect";
import { makeAppStore } from "../appQueryClient";
import { cardQueries } from "../queries/cards";

test("opening a prefetched card reuses the answer and still refreshes after invalidation", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const store = makeAppStore();
      let reads = 0;
      const detail = {
        ...cardQueries.byUrlId({ id: "card_1" }),
        queryFn: () => Effect.sync(() => ++reads),
      };
      yield* store.prefetch(detail);
      const unobserve = store.observe(store.entry(detail.queryKey, detail));
      expect(yield* store.ensureQueryData(detail)).toBe(1);
      expect(reads).toBe(1);
      yield* store.invalidateQueries({ queryKey: detail.queryKey });
      expect(yield* store.ensureQueryData(detail)).toBe(2);
      unobserve();
      store.dispose();
    })
  ));
