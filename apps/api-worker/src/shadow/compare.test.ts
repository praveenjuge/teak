import { describe, expect, test } from "bun:test";
import { compareAnswers } from "./compare";

const ok = (body: unknown) => ({ status: 200, body: body as never });

describe("compareAnswers", () => {
  test("matches equal answers", () => {
    expect(
      compareAnswers(ok({ a: 1, b: [1, 2] }), ok({ b: [1, 2], a: 1 })).match
    ).toBe(true);
  });

  test("names each differing field by its path", () => {
    const result = compareAnswers(
      ok({ items: [{ id: "a", title: "One" }] }),
      ok({ items: [{ id: "a", title: "Two" }] })
    );
    expect(result.differences).toEqual([
      { path: ".items[0].title", convex: '"One"', teakApi: '"Two"' },
    ]);
  });

  test("compares status codes", () => {
    const result = compareAnswers(ok(null), { status: 404, body: null });
    expect(result.differences[0]).toEqual({
      path: "status",
      convex: "200",
      teakApi: "404",
    });
  });

  test("tells a missing field from a null one", () => {
    expect(compareAnswers(ok({ a: null }), ok({})).match).toBe(false);
  });

  test("never compares cursors, only whether there is a next page", () => {
    expect(
      compareAnswers(
        ok({ page: [], continueCursor: "convex-cursor", isDone: false }),
        ok({ page: [], continueCursor: "tk1.abc", isDone: false })
      ).match
    ).toBe(true);
    expect(
      compareAnswers(
        ok({ pageInfo: { nextCursor: "abc" } }),
        ok({ pageInfo: { nextCursor: null } })
      ).match
    ).toBe(false);
  });

  test("compares signed links without their signature", () => {
    const link = (sig: string, exp: string) =>
      `https://files.teakvault.com/o/key.jpg?exp=${exp}&sig=${sig}&ct=image%2Fjpeg`;
    expect(
      compareAnswers(
        ok({ url: link("aaa", "1") }),
        ok({ url: link("bbb", "2") })
      ).match
    ).toBe(true);
    expect(
      compareAnswers(
        ok({ url: link("aaa", "1") }),
        ok({ url: link("aaa", "1").replace("key.jpg", "other.jpg") })
      ).match
    ).toBe(false);
  });

  test("tells a signed link from the same link unsigned", () => {
    const path = "https://files.teakvault.com/o/key.jpg";
    expect(
      compareAnswers(ok({ url: `${path}?exp=1&sig=aaa` }), ok({ url: path }))
        .match
    ).toBe(false);
  });

  test("records no link's signature in a difference", () => {
    const link = (file: string) =>
      `https://files.teakvault.com/o/${file}?exp=1&sig=secret123&ct=image%2Fjpeg`;
    const result = compareAnswers(
      ok({ url: link("key.jpg"), cards: [{ thumb: link("a.jpg") }] }),
      ok({ url: link("other.jpg"), cards: [] })
    );
    expect(result.differences).toEqual([
      { path: ".cards.length", convex: "1", teakApi: "0" },
      {
        path: ".url",
        convex:
          '"https://files.teakvault.com/o/key.jpg?exp=1&sig=…&ct=image%2Fjpeg"',
        teakApi:
          '"https://files.teakvault.com/o/other.jpg?exp=1&sig=…&ct=image%2Fjpeg"',
      },
    ]);
    const nested = compareAnswers(
      ok({ cards: [{ thumb: link("a.jpg") }] }),
      ok({ cards: null })
    );
    expect(JSON.stringify(nested.differences)).not.toContain("secret123");
  });

  test("keeps order for lists that aren't ranked", () => {
    expect(
      compareAnswers(
        ok([{ _id: "a" }, { _id: "b" }]),
        ok([{ _id: "b" }, { _id: "a" }])
      ).match
    ).toBe(false);
  });

  test("compares ranked lists as sets of documents", () => {
    const ranked = { ranked: true };
    expect(
      compareAnswers(
        ok({
          page: [
            { _id: "a", t: 1 },
            { _id: "b", t: 2 },
          ],
        }),
        ok({
          page: [
            { _id: "b", t: 2 },
            { _id: "a", t: 1 },
          ],
        }),
        ranked
      ).match
    ).toBe(true);
    const missing = compareAnswers(
      ok({ page: [{ _id: "a" }, { _id: "b" }] }),
      ok({ page: [{ _id: "a" }, { _id: "c" }] }),
      ranked
    );
    expect(missing.differences.map((d) => d.path)).toEqual([
      ".page[b]",
      ".page[c]",
    ]);
  });

  test("lets a countdown from each backend's clock differ by up to a minute", () => {
    expect(
      compareAnswers(ok({ quotaResetMs: 60_000 }), ok({ quotaResetMs: 54_000 }))
        .match
    ).toBe(true);
    expect(
      compareAnswers(ok({ quotaResetMs: 600_000 }), ok({ quotaResetMs: 1000 }))
        .match
    ).toBe(false);
  });

  test("keeps at most 25 differences", () => {
    const many = Array.from({ length: 40 }, (_, i) => i);
    const result = compareAnswers(ok(many), ok(many.map((i) => i + 1)));
    expect(result.differences).toHaveLength(25);
    expect(result.truncated).toBe(true);
  });
});
