import { describe, expect, test } from "vitest";
import { readBounded } from "../boundedRead";
import { newBackend } from "./helpers.testUtils";

const cardsSavedAt = async (savedAt: number[]) => {
  const t = newBackend();
  await t.run(async (ctx) => {
    for (const createdAt of savedAt) {
      await ctx.db.insert("cards", {
        userId: "owner",
        type: "text",
        content: `Card ${createdAt}`,
        createdAt,
        savedAt: createdAt,
        updatedAt: createdAt,
      });
    }
  });
  return (limit: number, order: "asc" | "desc" = "asc") =>
    t.run(async (ctx) => {
      const { rows, truncated } = await readBounded(
        ctx.db
          .query("cards")
          .withIndex("by_created", (q) => q.eq("userId", "owner"))
          .order(order),
        limit
      );
      return { createdAt: rows.map((row) => row.createdAt), truncated };
    });
};

describe("readBounded", () => {
  test("every row that fits the limit comes back, not truncated", async () => {
    const read = await cardsSavedAt([1, 2, 3]);
    expect(await read(3)).toEqual({ createdAt: [1, 2, 3], truncated: false });
    expect(await read(10)).toEqual({ createdAt: [1, 2, 3], truncated: false });
  });

  test("rows past the limit are reported, and the first ones kept in order", async () => {
    const read = await cardsSavedAt([1, 2, 3]);
    expect(await read(2)).toEqual({ createdAt: [1, 2], truncated: true });
    expect(await read(2, "desc")).toEqual({
      createdAt: [3, 2],
      truncated: true,
    });
    expect(await read(0)).toEqual({ createdAt: [], truncated: true });
  });

  test("an empty range is complete", async () => {
    const read = await cardsSavedAt([]);
    expect(await read(5)).toEqual({ createdAt: [], truncated: false });
  });
});
