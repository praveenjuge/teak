import { expect, test } from "bun:test";
import { Effect } from "effect";
import { makeVaultReadCache } from "./readCache";

const counted = () => {
  let runs = 0;
  return {
    compute: Effect.sync(() => {
      runs += 1;
      return [`card-${runs}`];
    }),
    runs: () => runs,
  };
};

test("keeps an ordering until a listed table is written", () => {
  const cache = makeVaultReadCache();
  const { compute, runs } = counted();
  const read = (key: string) => Effect.runSync(cache.orderedIds(key, compute));
  expect(read("title")).toEqual(["card-1"]);
  expect(read("title")).toEqual(["card-1"]);
  expect(runs()).toBe(1);
  cache.written("rate_limits");
  cache.written("workflow_dispatches");
  expect(read("title")).toEqual(["card-1"]);
  cache.written("cards");
  expect(read("title")).toEqual(["card-2"]);
  cache.written("card_opens");
  expect(read("title")).toEqual(["card-3"]);
  expect(read("site")).toEqual(["card-4"]);
  expect(runs()).toBe(4);
});
