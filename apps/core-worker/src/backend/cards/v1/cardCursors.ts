import { shuffleRank } from "@teak/shared/search/shuffle";
import { savedAtOf } from "@teak/shared/search/sort";
import { Effect } from "effect";
import type { V1Error } from "../../reads/v1/envelope";
import type { CardDoc } from "../finish";
import { invalidInput } from "./cardParams";

// The public API's cursors: base64 JSON that says where a list, search or
// shuffle stopped. A list's or walk's `page` is the backend's own page cursor
// (src/backend/reads/pagination.ts).

export const invalidCursor = () =>
  invalidInput("Query parameter `cursor` is invalid");

export interface ListAnchor {
  creationTime: number;
  savedAt: number;
}

export interface MatchAnchor {
  id: string;
  savedAt: number;
}

export type ApiCursor =
  | { mode: "start" }
  | { mode: "list"; anchor?: ListAnchor; page?: string }
  | { mode: "match"; anchor: MatchAnchor }
  | { mode: "relevance"; offset: number; ranked: boolean };

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const parseBase64Json = (
  cursor: string
): Effect.Effect<Record<string, unknown> | null, V1Error> =>
  Effect.try({ try: () => JSON.parse(atob(cursor)), catch: invalidCursor });

export const encodeCursor = (cursor: ApiCursor): string =>
  btoa(JSON.stringify(cursor));

const decodeList = (parsed: Record<string, unknown>): ApiCursor | null => {
  const anchor = parsed.anchor as Record<string, unknown> | undefined;
  const savedAt = isFiniteNumber(anchor?.savedAt) ? anchor.savedAt : undefined;
  const page = parsed.page;
  if (
    (anchor !== undefined &&
      !(savedAt !== undefined && isFiniteNumber(anchor.creationTime))) ||
    (page !== undefined && typeof page !== "string")
  ) {
    return null;
  }
  return {
    mode: "list",
    ...(anchor && savedAt !== undefined
      ? { anchor: { creationTime: anchor.creationTime as number, savedAt } }
      : {}),
    ...(typeof page === "string" ? { page } : {}),
  };
};

export const decodeCursor = Effect.fnUntraced(function* (
  cursor?: string
): Effect.fn.Return<ApiCursor, V1Error> {
  if (!cursor) {
    return { mode: "start" };
  }
  const parsed = yield* parseBase64Json(cursor);
  if (!parsed || typeof parsed !== "object") {
    return yield* Effect.fail(invalidCursor());
  }
  let decoded: ApiCursor | null = null;
  if (parsed.mode === "list") {
    decoded = decodeList(parsed);
  } else if (parsed.mode === "match") {
    const anchor = parsed.anchor as Record<string, unknown> | undefined;
    if (isFiniteNumber(anchor?.savedAt) && typeof anchor.id === "string") {
      decoded = {
        mode: "match",
        anchor: { id: anchor.id, savedAt: anchor.savedAt },
      };
    }
  } else if (
    parsed.mode === "relevance" &&
    isFiniteNumber(parsed.offset) &&
    typeof parsed.ranked === "boolean"
  ) {
    decoded = {
      mode: "relevance",
      offset: Math.max(0, Math.floor(parsed.offset)),
      ranked: parsed.ranked,
    };
  }
  if (!decoded) {
    return yield* Effect.fail(invalidCursor());
  }
  return decoded;
});

export const matchAnchorOf = (card: CardDoc): MatchAnchor => ({
  id: String(card._id),
  savedAt: savedAtOf(card),
});

export const listAnchorOf = (card: CardDoc): ListAnchor => ({
  creationTime: card._creationTime,
  savedAt: savedAtOf(card),
});

export const relevanceCursorRanked = Effect.fnUntraced(function* (
  cursor: string | undefined
): Effect.fn.Return<boolean | undefined> {
  if (!cursor) {
    return;
  }
  return yield* decodeCursor(cursor).pipe(
    Effect.map((decoded) =>
      decoded.mode === "relevance" ? decoded.ranked : undefined
    ),
    Effect.orElseSucceed(() => undefined)
  );
});

export interface ShuffleWalkPosition {
  page: string | null;
  segment: number;
}

export type ShuffleApiCursor =
  | { mode: "start" }
  | { mode: "walk"; position: ShuffleWalkPosition }
  | { mode: "after"; rank: number; id: string };

export const encodeShuffleCursor = (
  seed: number,
  cursor: Exclude<ShuffleApiCursor, { mode: "start" }>
): string =>
  btoa(
    JSON.stringify(
      cursor.mode === "walk"
        ? { mode: "shuffle", seed, position: cursor.position }
        : { mode: "shuffle", seed, rank: cursor.rank, id: cursor.id }
    )
  );

export const decodeShuffleCursor = Effect.fnUntraced(function* (
  seed: number,
  cursor: string | undefined
): Effect.fn.Return<ShuffleApiCursor, V1Error> {
  if (!cursor) {
    return { mode: "start" };
  }
  const parsed = yield* parseBase64Json(cursor);
  if (parsed?.mode !== "shuffle" || parsed.seed !== seed) {
    return yield* Effect.fail(invalidCursor());
  }
  if (parsed.position && typeof parsed.position === "object") {
    const position = parsed.position as Record<string, unknown>;
    if (
      typeof position.segment === "number" &&
      Number.isInteger(position.segment) &&
      position.segment >= 0 &&
      (position.page === null || typeof position.page === "string")
    ) {
      return {
        mode: "walk",
        position: { segment: position.segment, page: position.page },
      };
    }
  }
  if (isFiniteNumber(parsed.rank) && typeof parsed.id === "string") {
    return { mode: "after", rank: parsed.rank, id: parsed.id };
  }
  return yield* Effect.fail(invalidCursor());
});

export const isAfterShuffleAnchor = (
  seed: number,
  id: string,
  anchor: { rank: number; id: string }
) => {
  const rank = shuffleRank(seed, id);
  return rank > anchor.rank || (rank === anchor.rank && id > anchor.id);
};

export interface TombstoneCursor {
  creationTime: number;
  deletedAt: number;
}

export type ChangesCursor =
  | { phase: "cards"; cursor: string | null }
  | { phase: "tombstones"; after?: TombstoneCursor };

export const encodeChangesCursor = (cursor: ChangesCursor): string =>
  btoa(JSON.stringify({ v: 2, ...cursor }));

export const decodeChangesCursor = Effect.fnUntraced(function* (
  cursor?: string
): Effect.fn.Return<ChangesCursor, V1Error> {
  if (!cursor) {
    return { phase: "cards", cursor: null };
  }
  const value = yield* parseBase64Json(cursor);
  if (value?.v !== 2) {
    return yield* Effect.fail(invalidCursor());
  }
  if (
    value.phase === "cards" &&
    (value.cursor === null || typeof value.cursor === "string")
  ) {
    return { phase: "cards", cursor: value.cursor };
  }
  if (value.phase === "tombstones") {
    const after = value.after as Record<string, unknown> | undefined;
    if (after === undefined) {
      return { phase: "tombstones" };
    }
    if (
      typeof after.deletedAt === "number" &&
      typeof after.creationTime === "number"
    ) {
      return {
        phase: "tombstones",
        after: { creationTime: after.creationTime, deletedAt: after.deletedAt },
      };
    }
  }
  return yield* Effect.fail(invalidCursor());
});
