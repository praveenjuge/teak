import { beforeEach, describe, expect, test } from "bun:test";
import type { ClientCard } from "../cardTypes";
import {
  addWaitingNote,
  clearWaitingNotes,
  withWaitingNotes,
} from "../waitingNotes";

const card = (id: string, content: string, createdAt: number) =>
  ({
    aiTags: [],
    content,
    createdAt,
    id,
    tags: [],
    type: "text",
  }) as unknown as ClientCard;

const page = { items: [card("c1", "Older", 1)] };
const ids = (query = {}, on = page) =>
  withWaitingNotes(on, query).items.map(({ id }) => id);

beforeEach(clearWaitingNotes);

describe("notes waiting to sync", () => {
  test("stay on top of a newest-first list that reads again", () => {
    addWaitingNote(card("w1", "First", 10));
    addWaitingNote(card("w2", "Second", 11));
    expect(ids()).toEqual(["w2", "w1", "c1"]);
    clearWaitingNotes();
    expect(ids()).toEqual(["c1"]);
  });

  test("stay out of the lists they aren't in", () => {
    addWaitingNote(card("w1", "First", 10));
    expect(ids({ favorited: true })).toEqual(["c1"]);
    expect(ids({ sort: "oldest" })).toEqual(["c1"]);
    expect(ids({ q: "First" })).toEqual(["c1"]);
  });

  test("give way to the saved card, but not to an older card like it", () => {
    addWaitingNote(card("w1", "Older", 10));
    expect(ids()).toEqual(["w1", "c1"]);
    expect(ids({}, { items: [card("c2", "Older", 20)] })).toEqual(["c2"]);
  });
});
