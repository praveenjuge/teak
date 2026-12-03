import { InvalidCursorError } from "./appApi";

// teak-api's pagination cursors. Convex's are opaque to teak-api, so a
// cursor Convex wrote is refused as invalid (the app starts the list again,
// as it does when Convex refuses one) and teak-api writes its own: `tk1.`
// and base64 JSON of where the page stopped, usually the last row's sort
// key, so the next page starts after it even when rows were added or
// removed in between. A paginated read answers Convex's
// `{ page, isDone, continueCursor }`.

const PREFIX = "tk1.";

/** The cursor of a list read to its end. */
export const END_CURSOR = `${PREFIX}end`;

export interface Page<T> {
  continueCursor: string;
  isDone: boolean;
  page: T[];
}

/** A cursor holding `position`, which a read decodes with `decodePageCursor`. */
export const encodePageCursor = (position: unknown): string =>
  `${PREFIX}${btoa(encodeURIComponent(JSON.stringify(position)))}`;

/**
 * Where a page starts: `null` for the first page, `"end"` past the last,
 * or the position a cursor holds. Throws InvalidCursorError for a cursor
 * teak-api didn't write, or, given `isPosition`, one whose position isn't
 * the shape the read writes.
 */
export const decodePageCursor = <T>(
  cursor: string | null | undefined,
  isPosition?: (value: unknown) => value is T
): T | "end" | null => {
  if (!cursor) {
    return null;
  }
  if (cursor === END_CURSOR) {
    return "end";
  }
  if (!cursor.startsWith(PREFIX)) {
    throw new InvalidCursorError();
  }
  let position: unknown;
  try {
    position = JSON.parse(
      decodeURIComponent(atob(cursor.slice(PREFIX.length)))
    );
  } catch {
    throw new InvalidCursorError();
  }
  if (isPosition && !isPosition(position)) {
    throw new InvalidCursorError();
  }
  return position as T;
};

/** A page that ends the list. */
export const lastPage = <T>(page: T[]): Page<T> => ({
  page,
  isDone: true,
  continueCursor: END_CURSOR,
});

/** A page with more after it, continuing from `position`. */
export const nextPage = <T>(page: T[], position: unknown): Page<T> => ({
  page,
  isDone: false,
  continueCursor: encodePageCursor(position),
});
