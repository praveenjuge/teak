// A stored value, and the size it counts for.

export type Value =
  | null
  | bigint
  | number
  | boolean
  | string
  | ArrayBuffer
  | Value[]
  | { [key: string]: undefined | Value };

const utf8Length = (text: string): number =>
  new TextEncoder().encode(text).length;

/** A value's stored size in bytes, as the document size limits count it. */
const valueSize = (value: Value | undefined): number => {
  if (value === undefined) {
    return 0;
  }
  if (value === null || typeof value === "boolean") {
    return 1;
  }
  if (typeof value === "bigint" || typeof value === "number") {
    return 9;
  }
  if (typeof value === "string") {
    return 2 + utf8Length(value);
  }
  if (value instanceof ArrayBuffer) {
    return 2 + value.byteLength;
  }
  if (Array.isArray(value)) {
    return value.reduce<number>((size, item) => size + valueSize(item), 2);
  }
  let size = 2;
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined) {
      size += utf8Length(key) + 1 + valueSize(item);
    }
  }
  return size;
};

const ID_SIZE_ESTIMATE = 38;
const CREATION_TIME_SIZE = 23;

/**
 * A document's stored size, counting an ID and creation time it doesn't
 * carry yet.
 */
export const documentSize = (
  document: Record<string, Value | undefined>
): number =>
  valueSize(document as Value) +
  (document._id === undefined ? ID_SIZE_ESTIMATE : 0) +
  (document._creationTime === undefined ? CREATION_TIME_SIZE : 0);
