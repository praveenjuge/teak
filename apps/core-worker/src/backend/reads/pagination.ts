import { Result } from "effect";
import { InvalidCursorError } from "./appApi";

// The backend's pagination cursors: `tk1.` and base64 JSON of where the page
// stopped, usually the last row's sort key, so the next page starts after it
// even when rows were added or removed in between. Any other cursor is
// refused as invalid, and the app starts the list again. A paginated read
// answers `{ page, isDone, continueCursor }`.

const PREFIX = "tk1.";

export const END_CURSOR = `${PREFIX}end`;

export interface Page<T> {
  continueCursor: string;
  isDone: boolean;
  page: T[];
}

export const encodePageCursor = (position: unknown): string =>
  `${PREFIX}${btoa(encodeURIComponent(JSON.stringify(position)))}`;

/**
 * Where a page starts: `null` for the first page, `"end"` past the last,
 * or the position a cursor holds. Throws InvalidCursorError for a cursor
 * the backend didn't write, or, given `isPosition`, one whose position isn't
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
  const positionResult = Result.try(() =>
    JSON.parse(decodeURIComponent(atob(cursor.slice(PREFIX.length))))
  );
  if (Result.isFailure(positionResult)) {
    throw new InvalidCursorError();
  }
  const position: unknown = positionResult.success;
  if (isPosition && !isPosition(position)) {
    throw new InvalidCursorError();
  }
  return position as T;
};

export const lastPage = <T>(page: T[]): Page<T> => ({
  page,
  isDone: true,
  continueCursor: END_CURSOR,
});

export const nextPage = <T>(page: T[], position: unknown): Page<T> => ({
  page,
  isDone: false,
  continueCursor: encodePageCursor(position),
});
