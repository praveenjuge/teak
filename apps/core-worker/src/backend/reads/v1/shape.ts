import type { PageRequest } from "../appApi";
import { type V1Answer, v1Json } from "./envelope";

// How a domain read's or write's result becomes a `/v1` answer: a
// document's `_id` is `id` and `_creationTime` is `createdAt`.

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export const publicShape = (value: unknown): Json => {
  if (Array.isArray(value)) {
    return value.map(publicShape);
  }
  if (value === null || typeof value !== "object") {
    return (value ?? null) as Json;
  }
  const record = value as Record<string, unknown>;
  const shaped: Record<string, Json> = {};
  for (const [key, field] of Object.entries(record)) {
    if (field === undefined) {
      continue;
    }
    if (key === "_id") {
      shaped.id = publicShape(field);
    } else if (key === "_creationTime") {
      if (!("createdAt" in record)) {
        shaped.createdAt = publicShape(field);
      }
    } else {
      shaped[key] = publicShape(field);
    }
  }
  return shaped;
};

/** 200 with a result, in the API's shape. */
export const ok = (result: unknown): V1Answer =>
  v1Json(200, publicShape(result));

/** The page a query asks for. */
export const pageOf = (
  { cursor, limit }: { cursor?: string; limit?: number },
  defaultLimit = 50
): PageRequest => ({ cursor: cursor ?? null, numItems: limit ?? defaultLimit });

/** 200 with one page of a list. */
export const pageAnswer = ({
  continueCursor,
  isDone,
  page,
}: {
  continueCursor: string | null;
  isDone: boolean;
  page: readonly unknown[];
}): V1Answer =>
  ok({
    items: page,
    pageInfo: { hasMore: !isDone, nextCursor: isDone ? null : continueCursor },
  });
