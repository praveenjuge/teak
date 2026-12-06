// The values the app API and the workflow RPC carry, and their JSON form.
//
// Plain JSON, plus three tagged forms for what JSON can't hold: a 64-bit
// integer (`{ "$integer": base64 }`), bytes (`{ "$bytes": base64 }`) and a
// float JSON has no number for, NaN, ±Infinity or -0 (`{ "$float": base64 }`),
// each little-endian. Object keys are written sorted, and a key can't start
// with `$`. The native apps read and write the same form, so it doesn't change.

/** Sorts keys by UTF-16 code unit, as `Array.prototype.sort` does by default. */
const byCodeUnit = (a: string, b: string): number => {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
};
export type Value =
  | null
  | bigint
  | number
  | boolean
  | string
  | ArrayBuffer
  | Value[]
  | { [key: string]: undefined | Value };

export type JSONValue =
  | null
  | boolean
  | number
  | string
  | JSONValue[]
  | { [key: string]: JSONValue };

const MIN_INT64 = BigInt("-9223372036854775808");
const MAX_INT64 = BigInt("9223372036854775807");
const MAX_FIELD_NAME_LENGTH = 1024;

const isSpecialFloat = (n: number): boolean =>
  Number.isNaN(n) || !Number.isFinite(n) || Object.is(n, -0);

const toBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
};

const fromBase64 = (encoded: string): Uint8Array => {
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};

const eightBytes = (encoded: string, tag: string): DataView => {
  const bytes = fromBase64(encoded);
  if (bytes.byteLength !== 8) {
    throw new Error(
      `Received ${bytes.byteLength} bytes, expected 8 for ${tag}`
    );
  }
  return new DataView(bytes.buffer);
};

const checkFieldName = (key: string): void => {
  if (key.length > MAX_FIELD_NAME_LENGTH) {
    throw new Error(
      `Field name ${key} exceeds maximum field name length ${MAX_FIELD_NAME_LENGTH}.`
    );
  }
  if (key.startsWith("$")) {
    throw new Error(`Field name ${key} starts with a '$', which is reserved.`);
  }
  for (let i = 0; i < key.length; i += 1) {
    const code = key.charCodeAt(i);
    if (code < 32 || code >= 127) {
      throw new Error(
        `Field name ${key} has invalid character '${key[i]}': Field names can only contain non-control ASCII characters`
      );
    }
  }
};

const isPlainObject = (value: object): boolean => {
  const prototype = Object.getPrototypeOf(value);
  return (
    prototype === null ||
    prototype === Object.prototype ||
    prototype?.constructor?.name === "Object"
  );
};

const encode = (value: Value, path: string): JSONValue => {
  if (value === undefined) {
    throw new Error(
      `undefined is not a valid value${path ? ` (at ${path})` : ""}`
    );
  }
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string"
  ) {
    return value;
  }
  if (typeof value === "bigint") {
    if (value < MIN_INT64 || MAX_INT64 < value) {
      throw new Error(
        `BigInt ${value} does not fit into a 64-bit signed integer.`
      );
    }
    const buffer = new ArrayBuffer(8);
    new DataView(buffer).setBigInt64(0, value, true);
    return { $integer: toBase64(new Uint8Array(buffer)) };
  }
  if (typeof value === "number") {
    if (!isSpecialFloat(value)) {
      return value;
    }
    const buffer = new ArrayBuffer(8);
    new DataView(buffer).setFloat64(0, value, true);
    return { $float: toBase64(new Uint8Array(buffer)) };
  }
  if (value instanceof ArrayBuffer) {
    return { $bytes: toBase64(new Uint8Array(value)) };
  }
  if (Array.isArray(value)) {
    return value.map((item, i) => encode(item, `${path}[${i}]`));
  }
  if (typeof value !== "object" || !isPlainObject(value)) {
    throw new Error(
      `${String(value)} is not a supported value${path ? ` (at ${path})` : ""}`
    );
  }
  const out: Record<string, JSONValue> = {};
  const entries = Object.entries(value).sort(([a], [b]) => byCodeUnit(a, b));
  for (const [key, item] of entries) {
    if (item !== undefined) {
      checkFieldName(key);
      out[key] = encode(item, `${path}.${key}`);
    }
  }
  return out;
};

/** A value in its JSON form, ready for `JSON.stringify`. */
export const toWireJson = (value: Value): JSONValue => encode(value, "");

/** A value read back from its JSON form. */
export const fromWireJson = (value: JSONValue): Value => {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(fromWireJson);
  }
  const entries = Object.entries(value);
  if (entries.length === 1) {
    const [key, tagged] = entries[0] as [string, JSONValue];
    if (key === "$bytes") {
      if (typeof tagged !== "string") {
        throw new Error("Malformed $bytes field");
      }
      return fromBase64(tagged).buffer as ArrayBuffer;
    }
    if (key === "$integer") {
      if (typeof tagged !== "string") {
        throw new Error("Malformed $integer field");
      }
      return eightBytes(tagged, "$integer").getBigInt64(0, true);
    }
    if (key === "$float") {
      if (typeof tagged !== "string") {
        throw new Error("Malformed $float field");
      }
      const float = eightBytes(tagged, "$float").getFloat64(0, true);
      if (!isSpecialFloat(float)) {
        throw new Error(`Float ${float} should be encoded as a number`);
      }
      return float;
    }
  }
  const out: Record<string, Value> = {};
  for (const [key, item] of entries) {
    checkFieldName(key);
    out[key] = fromWireJson(item);
  }
  return out;
};

const utf8Length = (text: string): number =>
  new TextEncoder().encode(text).length;

/** A value's stored size in bytes, as the document size limits count it. */
export const valueSize = (value: Value | undefined): number => {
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
