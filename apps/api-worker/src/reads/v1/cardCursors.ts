import { shuffleRank } from "@teak/convex/shared/search/shuffle";
import { savedAtOf } from "@teak/convex/shared/search/sort";
import type { CardDoc } from "../cards/finish";
import { invalidInput } from "./cardParams";

// The public API's cursors (`publicApi/cursors.ts`): base64 JSON that says
// where a list, search or shuffle stopped. Where Convex's embeds its own
// paginate cursor (`page`), teak-api's embeds its own position instead.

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

const parseBase64Json = (cursor: string): Record<string, unknown> | null => {
  try {
    return JSON.parse(atob(cursor));
  } catch {
    throw invalidCursor();
  }
};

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

export const decodeCursor = (cursor?: string): ApiCursor => {
  if (!cursor) {
    return { mode: "start" };
  }
  const parsed = parseBase64Json(cursor);
  if (!parsed || typeof parsed !== "object") {
    throw invalidCursor();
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
    throw invalidCursor();
  }
  return decoded;
};

export const matchAnchorOf = (card: CardDoc): MatchAnchor => ({
  id: String(card._id),
  savedAt: savedAtOf(card),
});

export const listAnchorOf = (card: CardDoc): ListAnchor => ({
  creationTime: card._creationTime,
  savedAt: savedAtOf(card),
});

/** Whether a relevance cursor continues a ranked search; undefined for none. */
export const relevanceCursorRanked = (
  cursor: string | undefined
): boolean | undefined => {
  if (!cursor) {
    return;
  }
  try {
    const decoded = decodeCursor(cursor);
    return decoded.mode === "relevance" ? decoded.ranked : undefined;
  } catch {
    // A cursor that doesn't decode says nothing about ranking.
  }
};

/** A shuffle walk's place: a segment, and where in it (teak-api's cursor). */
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

export const decodeShuffleCursor = (
  seed: number,
  cursor: string | undefined
): ShuffleApiCursor => {
  if (!cursor) {
    return { mode: "start" };
  }
  const parsed = parseBase64Json(cursor);
  if (parsed?.mode !== "shuffle" || parsed.seed !== seed) {
    throw invalidCursor();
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
  throw invalidCursor();
};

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

export const decodeChangesCursor = (cursor?: string): ChangesCursor => {
  if (!cursor) {
    return { phase: "cards", cursor: null };
  }
  const value = parseBase64Json(cursor);
  if (value?.v !== 2) {
    throw invalidCursor();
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
      typeof after?.deletedAt === "number" &&
      typeof after.creationTime === "number"
    ) {
      return {
        phase: "tombstones",
        after: { creationTime: after.creationTime, deletedAt: after.deletedAt },
      };
    }
  }
  throw invalidCursor();
};
