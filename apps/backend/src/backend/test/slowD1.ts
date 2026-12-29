import { Effect } from "effect";

/**
 * `d1` with every query taking 20 ms, and the most that were open at once: a
 * test that reads must share a trip to the database checks `mostOpen`.
 */
export const slowD1 = (d1: D1Database) => {
  let open = 0;
  const seen = { mostOpen: 0 };
  const read = <T>(rows: () => Promise<T>) =>
    Effect.runPromise(
      Effect.gen(function* () {
        open += 1;
        seen.mostOpen = Math.max(seen.mostOpen, open);
        yield* Effect.sleep("20 millis");
        const found = yield* Effect.promise(rows);
        open -= 1;
        return found;
      })
    );
  const prepare = (sql: string) => {
    const statement = d1.prepare(sql);
    return {
      bind: (...values: unknown[]) => {
        const bound = statement.bind(...values);
        return {
          all: () => read(() => bound.all()),
          raw: () => read(() => bound.raw()),
          run: () => read(() => bound.run()),
        };
      },
    };
  };
  return { d1: { ...d1, prepare } as unknown as D1Database, seen };
};
