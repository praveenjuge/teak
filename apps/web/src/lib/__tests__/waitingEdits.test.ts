import { afterEach, describe, expect, test } from "bun:test";
import type { ClientCard } from "../cardTypes";
import {
  addWaitingEdit,
  answerWithEdits,
  dropWaitingEdits,
  waitingEdits,
} from "../waitingEdits";

const card = (id: string, fields: Partial<ClientCard> = {}) =>
  ({
    aiTags: [],
    content: "As it was",
    createdAt: 1,
    id,
    isFavorited: true,
    tags: [],
    type: "text",
    ...fields,
  }) as unknown as ClientCard;

const append = (cardId: string, more: string) =>
  addWaitingEdit(
    {
      cardIds: [cardId],
      edit: (now) => ({ ...now, content: `${now.content}${more}` }),
    },
    1
  );

const notHeld = () => undefined;

const contentOf = (answer: unknown) => (answer as ClientCard).content;

afterEach(() => dropWaitingEdits(waitingEdits()));

describe("edits waiting to sync", () => {
  test("show in a card read again, in the order they were made", () => {
    append("c1", ", edited");
    append("c1", ", twice");
    append("c2", ", another card");
    const read = (id: string) =>
      contentOf(
        answerWithEdits("getCard", {}, card(id), waitingEdits(), notHeld)
      );
    expect(read("c1")).toBe("As it was, edited, twice");
    expect(read("c3")).toBe("As it was");
  });

  test("show in an answer on its way as they synced", () => {
    append("c1", ", edited");
    const asked = waitingEdits();
    dropWaitingEdits(asked);
    const read = (since: typeof asked) =>
      contentOf(answerWithEdits("getCard", {}, card("c1"), since, notHeld));
    expect(read(asked)).toBe("As it was, edited");
    expect(read(waitingEdits())).toBe("As it was");
  });

  test("take a card out of a list it no longer belongs in", () => {
    addWaitingEdit(
      { cardIds: ["c1"], edit: (now) => ({ ...now, isFavorited: false }) },
      1
    );
    const page = { items: [card("c1"), card("c2")], pageInfo: {} };
    const ids = (query: object) =>
      (
        answerWithEdits(
          "listLibraryCards",
          { query },
          page,
          [],
          notHeld
        ) as typeof page
      ).items.map(({ id }) => id);
    expect(ids({ favorited: true })).toEqual(["c2"]);
    expect(ids({})).toEqual(["c1", "c2"]);
  });

  test("pin and unpin cards the pinned row's answer doesn't know of", () => {
    const pin = (id: string, isPinned: boolean) =>
      addWaitingEdit(
        { cardIds: [id], edit: (now) => ({ ...now, isPinned }) },
        1
      );
    pin("c1", false);
    pin("c3", true);
    pin("c4", true);
    pin("c2", false);
    pin("c2", true);
    pin("c5", true);
    pin("c5", false);
    append("c6", ", not pinned");
    const page = {
      items: [card("c1", { isPinned: true }), card("c2", { isPinned: true })],
      pageInfo: {},
    };
    const { items } = answerWithEdits(
      "listCards",
      { query: { pinned: true } },
      page,
      [],
      // As this page shows them, with the edits.
      (id) => card(id, { isPinned: id !== "c6" })
    ) as typeof page;
    expect(items.map(({ id, isPinned }) => [id, isPinned])).toEqual([
      ["c2", true],
      ["c4", true],
      ["c3", true],
    ]);
  });

  test("leave other answers alone", () => {
    append("c1", ", edited");
    const answer = { items: [{ id: "c1" }] };
    expect(answerWithEdits("listTags", {}, answer, [], notHeld)).toBe(answer);
    expect(answerWithEdits("getCard", {}, null, [], notHeld)).toBeNull();
  });
});
