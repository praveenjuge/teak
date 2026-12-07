import { describe, expect, test } from "bun:test";
import type { ClientCard } from "../cardTypes";
import { relatedOnlyCardIds } from "../relatedResults";

const card = (
  id: string,
  content: string,
  extra: Partial<ClientCard> & {
    hasFileText?: boolean;
    matchedByMeaning?: true;
  } = {}
) =>
  ({
    aiTags: [],
    content,
    createdAt: 0,
    id,
    isArchived: false,
    isFavorited: false,
    tags: [],
    type: "text",
    updatedAt: 0,
    ...extra,
  }) as ClientCard;

const related = (cards: ClientCard[], searchTerms: string) =>
  [...relatedOnlyCardIds(cards, { searchTerms, textMatchedByServer: true })]
    .sort()
    .join(",");

describe("relatedOnlyCardIds", () => {
  test("a meaning match without the words is related", () => {
    expect(
      related(
        [card("armchair", "Armchair by a window", { matchedByMeaning: true })],
        "reading nook"
      )
    ).toBe("armchair");
  });

  test("a meaning match that holds every word is a word match", () => {
    expect(
      related(
        [
          card("nook", "A reading nook by the stairs", {
            matchedByMeaning: true,
          }),
        ],
        "reading nook"
      )
    ).toBe("");
  });

  test("a meaning match holding only some of the words stays related", () => {
    expect(
      related(
        [card("chair", "A reading chair", { matchedByMeaning: true })],
        "reading nook"
      )
    ).toBe("chair");
  });

  test("an unmarked card is never related", () => {
    expect(related([card("plain", "Armchair")], "reading nook")).toBe("");
  });

  test("a marked card whose text the list leaves out is still related", () => {
    // An article link or a PDF the server marked: its own text didn't hold
    // the words, so the client's missing copy of it can't make it a match.
    expect(
      related(
        [
          card("pdf", "Invoice", {
            hasFileText: true,
            matchedByMeaning: true,
            type: "document",
          }),
          card("wiki", "https://en.wikipedia.org/wiki/Teak", {
            hasFileText: true,
            matchedByMeaning: true,
            type: "link",
          }),
        ],
        "zxqvbnm"
      )
    ).toBe("pdf,wiki");
  });

  test("an OR group's meaning match without the words is related", () => {
    expect(
      related(
        [
          card("apps", "https://teakvault.com/apps", {
            hasFileText: true,
            matchedByMeaning: true,
            type: "link",
          }),
          card("note", "e2e1206 roadmap", { type: "link" }),
        ],
        "(type:link OR type:image) e2e1206"
      )
    ).toBe("apps");
  });

  test("a like: search's cards are matches, not related", () => {
    expect(
      related(
        [
          card("wiki", "https://en.wikipedia.org/wiki/Teak", {
            hasFileText: true,
            matchedByMeaning: true,
            type: "link",
          }),
          card("note", "Forest walk", { matchedByMeaning: true }),
        ],
        `like:${"k".repeat(32)}`
      )
    ).toBe("");
  });
});
