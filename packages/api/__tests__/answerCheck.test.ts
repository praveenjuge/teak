import { describe, expect, test } from "bun:test";
import { checkV1Answer } from "../src/answerCheck";

describe("checkV1Answer", () => {
  const me = { data: { id: "u1", email: "a@example.com", locale: "en" } };

  test("an answer the contract describes fits", () => {
    expect(checkV1Answer("getMe", 200, me)).toEqual([]);
  });

  test("a key the contract doesn't name is drift", () => {
    expect(checkV1Answer("getMe", 200, { ...me, surprise: true })).not.toEqual(
      []
    );
  });

  test("a value of the wrong kind is drift, with its path", () => {
    const [problem] = checkV1Answer("getMe", 200, {
      data: { id: 1, email: "a@example.com" },
    });
    expect(problem).toStartWith("data.id: ");
  });

  test("an error body may carry more than code and error", () => {
    expect(
      checkV1Answer("startExport", 409, {
        code: "CONFLICT",
        error: "An export is already running",
        job: { id: "j1" },
      })
    ).toEqual([]);
    expect(checkV1Answer("startExport", 409, { error: "x" })).not.toEqual([]);
  });

  test("the web app's tile text on a grid page isn't drift", () => {
    const tile = {
      aiTags: [],
      appUrl: "https://teak.test/app/card/c1",
      createdAt: 1,
      id: "c1",
      isArchived: false,
      isFavorited: false,
      tags: [],
      title: "Note",
      type: "text",
      updatedAt: 1,
    };
    const page = (item: object) => ({
      items: [item],
      pageInfo: { hasMore: false, nextCursor: null },
    });
    expect(
      checkV1Answer(
        "listLibraryCards",
        200,
        page({ ...tile, tileText: { body: "Hi" } })
      )
    ).toEqual([]);
    expect(
      checkV1Answer("listCards", 200, page({ ...tile, tileText: {} }))
    ).not.toEqual([]);
  });

  test("an empty answer has nothing to check", () => {
    expect(checkV1Answer("deleteHighlight", 204, null)).toEqual([]);
  });
});
