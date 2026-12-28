import { Effect } from "effect";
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
 * or the position a cursor holds. Fails with InvalidCursorError for a cursor
 * the backend didn't write, or, given `isPosition`, one whose position isn't
 * the shape the read writes.
 */
export const decodePageCursor = Effect.fnUntraced(function* <T>(
  cursor: string | null | undefined,
  isPosition?: (value: unknown) => value is T
): Effect.fn.Return<T | "end" | null, InvalidCursorError> {
  if (!cursor) {
    return null;
  }
  if (cursor === END_CURSOR) {
    return "end";
  }
  if (!cursor.startsWith(PREFIX)) {
    return yield* Effect.fail(new InvalidCursorError());
  }
  const position: unknown = yield* Effect.try({
    try: () =>
      JSON.parse(decodeURIComponent(atob(cursor.slice(PREFIX.length)))),
    catch: () => new InvalidCursorError(),
  });
  if (isPosition && !isPosition(position)) {
    return yield* Effect.fail(new InvalidCursorError());
  }
  return position as T;
});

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
