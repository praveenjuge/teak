import { expect, test } from "bun:test";
import {
  addTypedTag,
  afterSentTags,
  noTagEdits,
  removeTag,
} from "../cardTagEdits";

const card = { aiTags: ["ai"], id: "card", isHidden: false, tags: ["manual"] };
const typed = (edits: typeof noTagEdits, input: string) =>
  addTypedTag(card, { ...edits, input }).edits;

test("quick edits build on each other while the card shows its old tags", () => {
  const added = typed(typed(noTagEdits, "#Draft"), "later");
  expect(added.pending).toEqual(["manual", "draft", "later"]);
  const removed = removeTag(card, added, { ai: false, tag: "manual" });
  expect(removed.command).toMatchObject({
    args: { cardId: "card", tags: ["draft", "later"] },
  });
});

test("one of Teak's tags is removed apart from the card's own", () => {
  const { command, edits } = removeTag(card, noTagEdits, {
    ai: true,
    tag: "ai",
  });
  expect(command).toMatchObject({ args: { cardId: "card", tag: "ai" } });
  expect(edits.pending).toBeNull();
});

test("an answered edit is dropped, unless a later one was sent", () => {
  const first = typed(noTagEdits, "first");
  const answer = { saved: false, tags: first.pending ?? [] };
  expect(afterSentTags(first, answer).pending).toBeNull();
  const second = typed(first, "second");
  expect(afterSentTags(second, answer)).toEqual(second);
  const saved = { saved: true, tags: second.pending ?? [] };
  expect(afterSentTags(second, saved).pending).toBeNull();
});
