import { describe, expect, test } from "bun:test";
import { CHROMIUM_TESTS, shardFiles, shardTests, specFiles } from "./shards";

describe("Chromium shards", () => {
  const files = specFiles(CHROMIUM_TESTS);

  test.each([1, 2, 4, 5, 6])(
    "%i shards run every spec file exactly once",
    (total) => {
      const shards = Array.from({ length: total }, (_, index) =>
        shardTests(CHROMIUM_TESTS, `${index + 1}/${total}`)
      );
      expect(shards.flat().sort()).toEqual(files);
      for (const shard of shards) {
        expect(shard.length).toBeGreaterThan(0);
      }
    }
  );

  test("a file with no timing weighs the average and still lands in one shard", () => {
    const shards = shardFiles(["a", "b", "new"], 2, { a: 10, b: 10 });
    expect(shards.flat().sort()).toEqual(["a", "b", "new"]);
    expect(shards.map((shard) => shard.length).sort()).toEqual([1, 2]);
  });

  test("the longest files spread across shards", () => {
    expect(
      shardFiles(["a", "b", "c", "d"], 2, { a: 100, b: 90, c: 20, d: 10 })
    ).toEqual([
      ["a", "d"],
      ["b", "c"],
    ]);
  });

  test("an E2E_SHARD that isn't index/total is refused", () => {
    expect(() => shardTests(CHROMIUM_TESTS, "5/4")).toThrow("E2E_SHARD");
    expect(() => shardTests(CHROMIUM_TESTS, "first")).toThrow("E2E_SHARD");
  });

  test("with no E2E_SHARD the suite keeps its patterns", () => {
    expect(shardTests(CHROMIUM_TESTS, "")).toEqual(CHROMIUM_TESTS);
  });
});
