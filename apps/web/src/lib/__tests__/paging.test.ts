import { expect, test } from "bun:test";
import { Effect } from "effect";
import { makeAppStore } from "../appQueryClient";

test("scrolling during a refresh loads the next page once with the fresh cursor", async () => {
  const store = makeAppStore();
  const key = ["pages"];
  const calls: string[] = [];
  const entry = store.entry(key, {
    queryKey: key,
    initialPageParam: "first",
    getNextPageParam: (page: unknown) => String(page),
    queryFn: ({ pageParam }) =>
      Effect.sync(() => {
        calls.push(String(pageParam));
        return pageParam === "first" ? "fresh" : "end";
      }).pipe(Effect.delay("5 millis")),
  });
  store.setQueryData(key, { pageParams: ["first"], pages: ["stale"] });
  await Effect.runPromise(
    Effect.all(
      [
        store.fetch(entry),
        store.fetchNextPage(entry),
        store.fetchNextPage(entry),
      ],
      { concurrency: "unbounded" }
    )
  );
  expect(calls).toEqual(["first", "fresh"]);
  expect(store.getQueryData(key)).toEqual({
    pageParams: ["first", "fresh"],
    pages: ["fresh", "end"],
  });
});
