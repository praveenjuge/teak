/// <reference types="bun" />

import { describe, expect, mock, test } from "bun:test";
import { Effect } from "effect";
import {
  createDraftKeeper,
  loadSaveDetails,
  makePatchQueue,
  patchCard,
} from "../../lib/cardDetails";
import { isPatchCardPayload } from "../../lib/cardPatch";
import type { CardPatchResponse } from "../../types/messages";
import { apiCard, apiEffectClient } from "../helpers/teakClient";

describe("patchCard", () => {
  test("sends only the fields that changed", async () => {
    const request = mock(async (_path: string, _init?: RequestInit) =>
      Response.json(apiCard())
    );
    expect(
      await Effect.runPromise(
        patchCard(
          { cardId: "card_1", tags: ["design"] },
          { client: apiEffectClient(request) }
        )
      )
    ).toEqual({ status: "updated" });
    expect(request.mock.calls[0]?.[0]).toBe("/v1/cards/card_1");
    expect(request.mock.calls[0]?.[1]?.method).toBe("PATCH");
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toEqual({
      tags: ["design"],
    });
  });

  test("says the change wasn't saved when Teak can't be reached", async () => {
    const request = mock(() =>
      Promise.reject(new TypeError("Failed to fetch"))
    );
    expect(
      await Effect.runPromise(
        patchCard(
          { cardId: "card_1", notes: "hi" },
          { client: apiEffectClient(request) }
        )
      )
    ).toMatchObject({ status: "error", code: "NETWORK" });
  });

  test("explains a rate limit", async () => {
    const request = async () =>
      Response.json({ code: "RATE_LIMITED", error: "slow" }, { status: 429 });
    expect(
      await Effect.runPromise(
        patchCard(
          { cardId: "card_1", tags: [] },
          { client: apiEffectClient(request) }
        )
      )
    ).toEqual({
      status: "error",
      code: "RATE_LIMITED",
      message: "Too many requests. Try again in a moment",
    });
  });

  test("passes on a refusal, such as another user's card", async () => {
    const request = async () =>
      Response.json(
        { code: "NOT_FOUND", error: "Card not found" },
        { status: 404 }
      );
    expect(
      await Effect.runPromise(
        patchCard(
          { cardId: "card_x", tags: [] },
          { client: apiEffectClient(request) }
        )
      )
    ).toEqual({
      status: "error",
      code: "NOT_FOUND",
      message: "Card not found",
    });
  });

  test("asks to sign in when the session is gone", async () => {
    expect(
      await Effect.runPromise(
        patchCard(
          { cardId: "card_1", tags: [] },
          { client: apiEffectClient(async () => null) }
        )
      )
    ).toEqual({ status: "unauthenticated" });
  });
});

describe("isPatchCardPayload", () => {
  test.each([
    ["tags", { cardId: "abc123", tags: ["design"] }],
    ["a note", { cardId: "abc123", notes: "x".repeat(10_000) }],
    ["a cleared note", { cardId: "abc123", notes: null }],
    [
      "tags with the ones added",
      { addedTags: ["Lamps"], cardId: "abc123", tags: ["design", "lamps"] },
    ],
  ])("accepts %s", (_label, payload) => {
    expect(isPatchCardPayload(payload)).toBe(true);
  });

  test.each([
    ["no change", { cardId: "abc123" }],
    ["a path in the id", { cardId: "../me", tags: [] }],
    ["a tag over 64 characters", { cardId: "abc", tags: ["a".repeat(65)] }],
    ["a blank tag", { cardId: "abc", tags: [" "] }],
    ["too many tags", { cardId: "abc", tags: new Array(101).fill("t") }],
    ["a huge note", { cardId: "abc", notes: "x".repeat(100_001) }],
    ["tags that aren't strings", { cardId: "abc", tags: [1] }],
    [
      "an added tag the change doesn't set",
      { addedTags: ["other"], cardId: "abc", tags: ["design"] },
    ],
    [
      "added tags without tags",
      { addedTags: ["design"], cardId: "abc", notes: "x" },
    ],
  ])("refuses %s", (_label, payload) => {
    expect(isPatchCardPayload(payload)).toBe(false);
  });
});

describe("loadSaveDetails", () => {
  const tags = Response.json({
    items: [
      { name: "rare", count: 1 },
      { name: "design", count: 9 },
      { name: "art", count: 9 },
    ],
  });

  test("offers the library's most used tags first", async () => {
    const request = mock(async () => tags.clone());
    expect(
      await Effect.runPromise(
        loadSaveDetails(
          { cardId: "card_1", alreadySaved: false },
          { client: apiEffectClient(request) }
        )
      )
    ).toEqual({ status: "ok", libraryTags: ["art", "design", "rare"] });
    expect(request).toHaveBeenCalledTimes(1);
  });

  test("reads an existing card's own tags and note", async () => {
    const request = mock(async (path: string) =>
      path === "/v1/tags"
        ? tags.clone()
        : Response.json(apiCard({ notes: null, tags: ["design"] }))
    );
    expect(
      await Effect.runPromise(
        loadSaveDetails(
          { cardId: "card_1", alreadySaved: true },
          { client: apiEffectClient(request) }
        )
      )
    ).toEqual({
      status: "ok",
      libraryTags: ["art", "design", "rare"],
      card: { notes: "", tags: ["design"] },
    });
  });

  test("fails when an existing card can't be read", async () => {
    const request = mock(async (path: string) =>
      path === "/v1/tags"
        ? tags.clone()
        : Response.json({ code: "NOT_FOUND", error: "Gone" }, { status: 404 })
    );
    expect(
      await Effect.runPromise(
        loadSaveDetails(
          { cardId: "card_1", alreadySaved: true },
          { client: apiEffectClient(request) }
        )
      )
    ).toMatchObject({ status: "error", code: "NOT_FOUND" });
  });
});

describe("makePatchQueue", () => {
  test("lands one card's patches in the order they were sent", async () => {
    const landed: string[] = [];
    const releases: Array<() => void> = [];
    const send = mock((payload: { cardId: string; notes?: string | null }) =>
      Effect.callback<CardPatchResponse>((resume) => {
        releases.push(() => {
          landed.push(String(payload.notes));
          resume(Effect.succeed({ status: "updated" }));
        });
      })
    );
    const queue = Effect.runSync(makePatchQueue(send));
    const first = Effect.runPromise(queue({ cardId: "card_1", notes: "old" }));
    const second = Effect.runPromise(queue({ cardId: "card_1", notes: "new" }));
    await Bun.sleep(0);
    expect(send).toHaveBeenCalledTimes(1);
    releases[0]?.();
    await first;
    await Bun.sleep(0);
    releases[1]?.();
    await second;
    expect(landed).toEqual(["old", "new"]);
  });
});

describe("createDraftKeeper", () => {
  const sent = () =>
    mock((_payload: unknown) =>
      Effect.succeed<CardPatchResponse>({ status: "updated" })
    );

  test("sends the popup's last draft once, when the popup closes", async () => {
    const send = sent();
    const keeper = createDraftKeeper(send);
    keeper.update({ draft: { cardId: "card_1", notes: "half" } });
    keeper.update({ draft: { cardId: "card_1", notes: "half typed" } });
    await Effect.runPromise(keeper.flush);
    await Effect.runPromise(keeper.flush);
    expect(send.mock.calls).toEqual([
      [{ cardId: "card_1", notes: "half typed" }],
    ]);
  });

  test("sends nothing once the popup saved everything", async () => {
    const send = sent();
    const keeper = createDraftKeeper(send);
    keeper.update({ draft: { cardId: "card_1", notes: "saved" } });
    keeper.update({ draft: null });
    expect(await Effect.runPromise(keeper.flush)).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  test("drops a draft that isn't a valid patch", async () => {
    const send = sent();
    const keeper = createDraftKeeper(send);
    keeper.update({ draft: { cardId: "../me", tags: ["x"] } });
    await Effect.runPromise(keeper.flush);
    expect(send).not.toHaveBeenCalled();
  });
});
