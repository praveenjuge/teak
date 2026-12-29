import { describe, expect, test } from "bun:test";
import type { ClientCard } from "@/lib/cardTypes";
import { englishTranslator } from "@/lib/englishTranslators";
import {
  caughtUp,
  NO_EDITS,
  saveEnded,
  saveStarted,
  saveStateOf,
  unsavedUpdates,
  withEdit,
  withRefused,
} from "../cardEdits";
import { emptiedContentNotice } from "../cardModalText";

const cardOf = (extra: Partial<ClientCard> = {}) =>
  ({ content: "Hello", id: "a", type: "text", ...extra }) as ClientCard;

describe("unsavedUpdates", () => {
  test("lists an edit that differs from the card", () => {
    expect(
      unsavedUpdates({ notes: "old" }, withEdit(NO_EDITS, "notes", "new"))
    ).toEqual([{ field: "notes", value: "new" }]);
  });

  test("skips an edit back to what the card already has", () => {
    const same = withEdit(NO_EDITS, "notes", "same");
    expect(unsavedUpdates({ notes: "same" }, same)).toEqual([]);
    expect(unsavedUpdates({}, withEdit(NO_EDITS, "notes", ""))).toEqual([]);
  });

  test("doesn't send a value again while its save is on its way back", () => {
    const edits = {
      ...withEdit(NO_EDITS, "content", "ab"),
      saved: { content: "ab" },
    };
    expect(unsavedUpdates({ content: "a" }, edits)).toEqual([]);
  });

  test("saves an undo to an earlier value once the card has moved on", () => {
    const edits = withEdit(NO_EDITS, "content", "ab");
    expect(unsavedUpdates({ content: "abc" }, edits)).toEqual([
      { field: "content", value: "ab" },
    ]);
  });

  test("saves an undo while the card on screen still has the text undone to", () => {
    const ticked = [{ field: "content", value: "- [x] a" }] as const;
    const card = { content: "- [ ] a" };
    const sending = saveStarted(
      withEdit(NO_EDITS, "content", "- [x] a"),
      ticked
    );
    expect(unsavedUpdates(card, sending)).toEqual([]);
    const undone = withEdit(sending, "content", "- [ ] a");
    const undo = [{ field: "content", value: "- [ ] a" }] as const;
    expect(unsavedUpdates(card, undone)).toEqual([...undo]);
    const ended = saveEnded(undone, {
      current: true,
      failed: false,
      refused: [],
      sent: ticked,
    });
    expect(unsavedUpdates(card, ended)).toEqual([...undo]);
  });

  test("never saves a link title someone has cleared", () => {
    const card = { metadataTitle: "My name for it" };
    const titled = (metadataTitle: string) =>
      unsavedUpdates(card, withEdit(NO_EDITS, "metadataTitle", metadataTitle));
    expect(titled("")).toEqual([]);
    expect(titled("   ")).toEqual([]);
    expect(titled("A new name")).toEqual([
      { field: "metadataTitle", value: "A new name" },
    ]);
  });

  test("an emptied note isn't saved", () => {
    const edits = withEdit(NO_EDITS, "content", " \n ");
    expect(unsavedUpdates(cardOf(), edits)).toEqual([]);
  });
});

test("a save says so until the card read again has its value", () => {
  const written = withEdit(NO_EDITS, "notes", "New");
  expect(saveStateOf(cardOf(), written)).toBe("unsaved");
  const sending = saveStarted(written, [{ field: "notes", value: "New" }]);
  expect(saveStateOf(cardOf(), sending)).toBe("saving");
  const saved = saveEnded(sending, {
    current: true,
    failed: false,
    refused: [],
    sent: [{ field: "notes", value: "New" }],
  });
  expect(saveStateOf(cardOf(), saved)).toBe("saved");
  const read = caughtUp({ notes: "New" }, saved);
  expect(read.pending.notes).toBeUndefined();
  expect(read.saved.notes).toBeUndefined();
});

test("text typed during a save outlives the card read after it", () => {
  const typing = {
    ...withEdit(NO_EDITS, "notes", "New note"),
    saved: { notes: "New" },
  };
  const read = caughtUp({ notes: "New" }, typing);
  expect(read.pending.notes).toBe("New note");
  expect(unsavedUpdates({ notes: "New" }, read)).toEqual([
    { field: "notes", value: "New note" },
  ]);
});

test("a save that fails for the open card keeps the text to send again", () => {
  const written = withEdit(NO_EDITS, "notes", "New");
  const ended = saveEnded(
    saveStarted(written, [{ field: "notes", value: "New" }]),
    {
      current: true,
      failed: true,
      refused: [{ field: "notes", value: "New" }],
      sent: [],
    }
  );
  expect(saveStateOf(cardOf(), ended)).toBe("error");
  expect(unsavedUpdates(cardOf(), ended)).toEqual([
    { field: "notes", value: "New" },
  ]);
});

test("a save that fails for a card left behind leaves the open one alone", () => {
  const sending = saveStarted(saveStarted(NO_EDITS, []), []);
  const ended = saveEnded(sending, {
    current: false,
    failed: true,
    refused: [{ field: "notes", value: "Left" }],
    sent: [],
  });
  expect(ended.failed).toBe(false);
  expect(saveStateOf(cardOf(), ended)).toBe("saving");
});

test("a refused text goes under what was written since", () => {
  const refused = [
    { field: "notes", value: "Refused" },
    { field: "content", value: "Kept" },
  ] as const;
  const { pending } = withRefused(
    withEdit(NO_EDITS, "notes", "Newer"),
    refused
  );
  expect(pending).toEqual({ content: "Kept", notes: "Newer" });
});

test.each([
  ["text", "Empty notes aren't saved. The note keeps its last text."],
  ["quote", "Empty quotes aren't saved. The quote keeps its last text."],
] as const)("leaving an emptied %s says it isn't saved", (type, notice) => {
  expect(
    emptiedContentNotice(
      cardOf({ type }),
      "  \n",
      englishTranslator("cardModal")
    )
  ).toBe(notice);
});
