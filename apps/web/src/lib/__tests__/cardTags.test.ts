import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  addTagToCard,
  explainInvalidTagEdit,
  parseTagList,
  tagsWithAdded,
  tagsWithout,
} from "../cardTags";

describe("adding a typed tag to a card", () => {
  test("trims and lowercases it, as the Apple and Android apps do", () => {
    expect(addTagToCard({ tags: ["design"] }, "  Web Dev ")).toEqual({
      hides: false,
      kind: "add",
      tag: "web dev",
      tags: ["design", "web dev"],
    });
  });

  test("drops leading #s, so #Reading is the tag reading", () => {
    expect(addTagToCard({ tags: [] }, " #Reading")).toMatchObject({
      kind: "add",
      tag: "reading",
    });
    expect(addTagToCard({ tags: ["Reading"] }, "##reading")).toEqual({
      existing: "Reading",
      kind: "exists",
    });
    expect(addTagToCard({ tags: [] }, "#")).toEqual({ kind: "empty" });
  });

  test("names the tag the card already has, whatever its case", () => {
    expect(addTagToCard({ tags: ["Design"] }, "design")).toEqual({
      existing: "Design",
      kind: "exists",
    });
  });

  test("adds nothing for a blank tag", () => {
    expect(addTagToCard({ tags: [] }, "   ")).toEqual({ kind: "empty" });
  });

  test("refuses a tag longer than 64 characters with the server's reason", () => {
    expect(addTagToCard({ tags: [] }, "a".repeat(65))).toEqual({
      kind: "invalid",
      message: "Each tag must be at most 64 characters",
    });
  });

  test("says a hidden tag hides the card, unless it was hidden already", () => {
    expect(addTagToCard({ tags: [] }, "Secret")).toMatchObject({
      hides: true,
      tag: "secret",
    });
    expect(
      addTagToCard({ isHidden: true, tags: ["hidden"] }, "secret")
    ).toMatchObject({ hides: false });
  });
});

describe("a bulk tag edit", () => {
  test("reads commas as separate tags, once each, as typed tags", () => {
    expect(parseTagList(" Design, later ,design,, Later")).toEqual([
      "design",
      "later",
    ]);
  });

  test("drops a typed tag's leading #s but keeps a picked tag as cards have it", () => {
    expect(parseTagList("#Later, ## soon, #x", ["#x"])).toEqual([
      "later",
      "soon",
      "#x",
    ]);
  });

  test("keeps typed tags as written when they name tags to remove", () => {
    expect(parseTagList("#old, keep", ["#old", "keep"])).toEqual([
      "#old",
      "keep",
    ]);
  });

  test("adds after the tags a card has, keeping the one it has", () => {
    expect(tagsWithAdded(["Design"], ["design", "Later"])).toEqual([
      "Design",
      "Later",
    ]);
  });

  test("removes a tag whatever its case", () => {
    expect(tagsWithout(["Design", "Keep"], ["DESIGN"])).toEqual(["Keep"]);
  });

  test("checks length only when adding: removing names tags cards have", () => {
    const long = ["a".repeat(65)];
    expect(explainInvalidTagEdit(long, "add")).toEqual({ kind: "tooLong" });
    expect(explainInvalidTagEdit(long, "remove")).toBeNull();
  });

  test("names at most 20 tags at a time", () => {
    const tags = Array.from({ length: 21 }, (_, index) => `t${index}`);
    expect(explainInvalidTagEdit(tags, "remove")).toEqual({ kind: "tooMany" });
  });
});

interface BulkTagRow {
  error: "EMPTY" | "NAME_TOO_LONG" | "TOO_MANY_TAGS" | null;
  tags: string[];
  text: string;
}

// The rows Apple's and Android's BulkTags run too.
const sharedFixture = <T>(name: string): T =>
  JSON.parse(
    readFileSync(
      join(
        import.meta.dir,
        `../../../../../packages/shared/__tests__/fixtures/${name}.json`
      ),
      "utf8"
    )
  ) as T;

const bulkTagRows = sharedFixture<{ rows: BulkTagRow[] }>("bulkTags").rows;

const BULK_TAG_ERRORS = {
  tooLong: "NAME_TOO_LONG",
  tooMany: "TOO_MANY_TAGS",
} as const;

describe("tags typed for many cards (bulkTags.json)", () => {
  test.each(bulkTagRows)("$text", ({ error, tags, text }) => {
    const parsed = parseTagList(text);
    expect(parsed).toEqual(tags);
    const problem = explainInvalidTagEdit(parsed, "add");
    const code =
      parsed.length === 0 ? "EMPTY" : problem && BULK_TAG_ERRORS[problem.kind];
    expect(code ?? null).toBe(error);
  });
});

// Apple's HiddenTags.addedHint and Android's Tags.hiddenHintText run these too.
const hintRows = sharedFixture<{
  hint: { added: string; before: string[]; hides: boolean }[];
}>("tags").hint;

describe("adding a tag that hides the card (tags.json)", () => {
  test.each(hintRows)("$before + $added", ({ added, before, hides }) => {
    const result = addTagToCard({ tags: before }, added);
    expect(result.kind === "add" && result.hides).toBe(hides);
  });
});
