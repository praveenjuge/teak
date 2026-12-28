import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import {
  decodeChangesCursor,
  decodeCursor,
  decodeShuffleCursor,
  encodeChangesCursor,
  encodeCursor,
  encodeShuffleCursor,
} from "./cardCursors";

// The public API's cursors, decoded as `publicApi/cursors.ts` decodes them:
// each one it writes reads back the same, and a shape it can't continue
// from is the API's invalid cursor.

const raw = (value: unknown) => btoa(JSON.stringify(value));

const refused = (decode: () => Effect.Effect<unknown, unknown>) =>
  expect(() => Effect.runSync(decode())).toThrow(
    "Query parameter `cursor` is invalid"
  );

describe("list, match and relevance cursors", () => {
  it.live("read back what they wrote", () =>
    Effect.gen(function* () {
      for (const cursor of [
        { mode: "list" },
        { mode: "list", page: "p1" },
        { mode: "list", anchor: { creationTime: 2, savedAt: 1 }, page: "p2" },
        { mode: "match", anchor: { id: "k1", savedAt: 5 } },
        { mode: "relevance", offset: 20, ranked: true },
      ] as const) {
        expect(yield* decodeCursor(encodeCursor(cursor))).toEqual(cursor);
      }
      expect(yield* decodeCursor()).toEqual({ mode: "start" });
    })
  );

  it.live("floor a relevance offset at zero", () =>
    Effect.gen(function* () {
      expect(
        yield* decodeCursor(
          raw({ mode: "relevance", offset: -3.5, ranked: false })
        )
      ).toEqual({ mode: "relevance", offset: 0, ranked: false });
    })
  );

  it("refuse a shape they can't continue from", () => {
    for (const value of [
      { mode: "list", anchor: { creationTime: 2 } },
      { mode: "list", anchor: { savedAt: 1 } },
      { mode: "list", page: 7 },
      { mode: "match", anchor: { savedAt: 1 } },
      { mode: "match", anchor: { id: "k1", savedAt: "1" } },
      { mode: "relevance", offset: 1 },
      { mode: "other" },
      null,
    ]) {
      refused(() => decodeCursor(raw(value)));
    }
    refused(() => decodeCursor("not base64 json"));
  });
});

describe("shuffle cursors", () => {
  it.live("read back a walk position or an anchor", () =>
    Effect.gen(function* () {
      const walk = {
        mode: "walk",
        position: { segment: 2, page: null },
      } as const;
      expect(
        yield* decodeShuffleCursor(7, encodeShuffleCursor(7, walk))
      ).toEqual(walk);
      const after = { mode: "after", rank: 0.25, id: "k1" } as const;
      expect(
        yield* decodeShuffleCursor(7, encodeShuffleCursor(7, after))
      ).toEqual(after);
      expect(yield* decodeShuffleCursor(7, undefined)).toEqual({
        mode: "start",
      });
    })
  );

  it("refuse another seed's cursor, or a position that isn't one", () => {
    const cursor = encodeShuffleCursor(7, { mode: "after", rank: 1, id: "k" });
    refused(() => decodeShuffleCursor(8, cursor));
    for (const value of [
      { mode: "shuffle", seed: 7, position: { segment: -1, page: null } },
      { mode: "shuffle", seed: 7, position: { segment: 1.5, page: null } },
      { mode: "shuffle", seed: 7, position: { segment: 1, page: 3 } },
      { mode: "shuffle", seed: 7, rank: "1", id: "k" },
      { mode: "list", seed: 7 },
    ]) {
      refused(() => decodeShuffleCursor(7, raw(value)));
    }
  });
});

describe("changes cursors", () => {
  it.live("read back the cards phase, then the tombstones phase", () =>
    Effect.gen(function* () {
      for (const cursor of [
        { phase: "cards", cursor: null },
        { phase: "cards", cursor: "c1" },
        { phase: "tombstones" },
        { phase: "tombstones", after: { creationTime: 3, deletedAt: 4 } },
      ] as const) {
        expect(yield* decodeChangesCursor(encodeChangesCursor(cursor))).toEqual(
          cursor
        );
      }
      expect(yield* decodeChangesCursor()).toEqual({
        phase: "cards",
        cursor: null,
      });
    })
  );

  it("refuse another version, or a phase that isn't the feed's shape", () => {
    for (const value of [
      { v: 1, phase: "cards", cursor: null },
      { phase: "cards", cursor: null },
      { v: 2, phase: "cards", cursor: 5 },
      { v: 2, phase: "tombstones", after: { deletedAt: 4 } },
      { v: 2, phase: "tombstones", after: { deletedAt: "4", creationTime: 3 } },
      { v: 2, phase: "other" },
    ]) {
      refused(() => decodeChangesCursor(raw(value)));
    }
  });
});
