import type { PublicApiOperationId } from "./contract";

// Keys the API adds to some answers for Teak's web app alone. They aren't in
// the contract, so the API guide, the OpenAPI document and the native apps'
// generated models never show them, and they may change without notice.
// The typed client takes them off before it decodes an answer and puts them
// back after; the answer check doesn't count them as drift.

/** `listLibraryCards` with `gridPreview`: each word tile's plain text. */
export const WEB_ONLY_ITEM_FIELDS = ["tileText"] as const;

const WEB_ONLY_OPERATIONS: ReadonlySet<PublicApiOperationId> = new Set([
  "listLibraryCards",
]);

/** Whether answers to `id` can hold the web app's own keys. */
export const hasWebOnlyFields = (id: PublicApiOperationId): boolean =>
  WEB_ONLY_OPERATIONS.has(id);

type Extras = ReadonlyMap<number, Record<string, unknown>>;

const itemsOf = (body: unknown): unknown[] | undefined => {
  const items =
    body && typeof body === "object"
      ? (body as { items?: unknown }).items
      : undefined;
  return Array.isArray(items) ? items : undefined;
};

/**
 * `body` without the web app's own keys, and those keys by item, for
 * `withWebOnlyFields`. Answers to other operations come back as they are.
 */
export const withoutWebOnlyFields = (
  id: PublicApiOperationId,
  body: unknown
): { body: unknown; extras: Extras } => {
  const items = WEB_ONLY_OPERATIONS.has(id) ? itemsOf(body) : undefined;
  const extras = new Map<number, Record<string, unknown>>();
  if (!items) {
    return { body, extras };
  }
  const stripped = items.map((item, index) => {
    if (!item || typeof item !== "object") {
      return item;
    }
    const kept: Record<string, unknown> = { ...item };
    const taken: Record<string, unknown> = {};
    for (const field of WEB_ONLY_ITEM_FIELDS) {
      if (Object.hasOwn(kept, field)) {
        taken[field] = kept[field];
        delete kept[field];
      }
    }
    if (Object.keys(taken).length > 0) {
      extras.set(index, taken);
    }
    return kept;
  });
  return extras.size > 0
    ? { body: { ...(body as object), items: stripped }, extras }
    : { body, extras };
};

/** A decoded answer with the keys `withoutWebOnlyFields` took off. */
export const withWebOnlyFields = <A>(decoded: A, extras: Extras): A => {
  const items = extras.size > 0 ? itemsOf(decoded) : undefined;
  if (!items) {
    return decoded;
  }
  return {
    ...(decoded as object),
    items: items.map((item, index) => {
      const taken = extras.get(index);
      return taken ? { ...(item as object), ...taken } : item;
    }),
  } as A;
};
