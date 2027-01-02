import { beforeEach, describe, expect, test } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { workerTransport } from "@/__tests__/helpers/testDoubles";
import { setWorkerTransport } from "../appApi";
import { fetchKey } from "../appQueries";
import type { ClientCard } from "../cardTypes";
import {
  addWaitingNote,
  dropWaitingNotes,
  waitingNotes,
  withWaitingNotes,
} from "../waitingNotes";

const clearWaitingNotes = () => dropWaitingNotes(waitingNotes());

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

beforeEach(() => void clearWaitingNotes());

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
    const now = 1_000_000_000;
    addWaitingNote(card("w1", "Older", now));
    addWaitingNote(card("w2", "Newer", now));
    expect(ids()).toEqual(["w2", "w1", "c1"]);
    const synced = { items: [card("c2", "Older", now + 9), ...page.items] };
    expect(ids({}, synced)).toEqual(["w2", "c2", "c1"]);
    // Gone for good: a list that reads again doesn't bring it back.
    expect(ids()).toEqual(["w2", "c1"]);
  });

  test("give way to the card they are known to be, whatever its text", () => {
    addWaitingNote(card("w1", '"Quoted"', 10), "c2");
    const synced = { items: [card("c2", "Quoted", 20), ...page.items] };
    expect(ids()).toEqual(["w1", "c1"]);
    expect(ids({}, synced)).toEqual(["c2", "c1"]);
  });

  test("give way to a long note's excerpt and to a link's card", () => {
    addWaitingNote(card("w1", "A long note", 10));
    addWaitingNote(card("w2", "https://example.com/", 10));
    const saved = [
      { ...card("c2", "A long", 20), contentIsExcerpt: true },
      { ...card("c3", "", 20), url: "https://example.com/" },
    ];
    expect(ids({}, { items: saved })).toEqual(["c2", "c3"]);
  });

  it.live("stay in a list the server answers, until it has them", () =>
    Effect.gen(function* () {
      process.env.VITE_PUBLIC_API_URL = "https://api.test.example/api";
      let items = page.items;
      setWorkerTransport(
        workerTransport(() =>
          Effect.succeed(Response.json({ items, pageInfo: { hasMore: false } }))
        )
      );
      const read = Effect.gen(function* () {
        const key = ["app", "listLibraryCards", { query: {} }, "pages", 30];
        const answer = yield* fetchKey(key, { cursor: null, numItems: 30 });
        return (answer as typeof page).items.map(({ id }) => id);
      });
      addWaitingNote(card("w1", "First", 10));
      expect(yield* read).toEqual(["w1", "c1"]);
      items = [card("c2", "First", 20), ...page.items];
      expect(yield* read).toEqual(["c2", "c1"]);
      // An edit of that card doesn't bring the note back.
      items = [card("c2", "Changed", 20), ...page.items];
      expect(yield* read).toEqual(["c2", "c1"]);
      setWorkerTransport(null);
    })
  );
});
