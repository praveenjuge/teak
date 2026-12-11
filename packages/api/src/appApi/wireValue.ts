// The values the app API carries, and their JSON form.
//
// Plain JSON, plus three tagged forms for what JSON can't hold: a 64-bit
// integer (`{ "$integer": base64 }`), bytes (`{ "$bytes": base64 }`) and a
// float JSON has no number for, NaN, ±Infinity or -0 (`{ "$float": base64 }`),
// each little-endian. Object keys are written sorted, and a key can't start
// with `$`. Native builds older than 1.1.0 read and write the same form, so it
// doesn't change.
//
// `WireValueFromJson` is the form as an Effect Schema transformation;
// `toWireJson` and `fromWireJson` run the same steps and throw.

import {
  Data,
  Effect,
  Result,
  Schema,
  SchemaIssue,
  SchemaTransformation,
} from "effect";
import { Base64 } from "effect/encoding";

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

/** Why a value has no wire form, or a JSON value reads as no value. */
export class WireValueError extends Data.TaggedError("WireValueError")<{
  readonly message: string;
}> {}

type Wire<A> = Result.Result<A, WireValueError>;

const refuse = (message: string): Wire<never> =>
  Result.fail(new WireValueError({ message }));

const MIN_INT64 = BigInt("-9223372036854775808");
const MAX_INT64 = BigInt("9223372036854775807");
const MAX_FIELD_NAME_LENGTH = 1024;

const isSpecialFloat = (n: number): boolean =>
  Number.isNaN(n) || !Number.isFinite(n) || Object.is(n, -0);

const eightBytes = (encoded: string, tag: string): Wire<DataView> => {
  const decoded = Base64.decodeLenient(encoded);
  if (Result.isFailure(decoded)) {
    return refuse(`Malformed ${tag} field`);
  }
  const bytes = decoded.success;
  return bytes.byteLength === 8
    ? Result.succeed(
        new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      )
    : refuse(`Received ${bytes.byteLength} bytes, expected 8 for ${tag}`);
};

const checkFieldName = (key: string): Wire<string> => {
  if (key.length > MAX_FIELD_NAME_LENGTH) {
    return refuse(
      `Field name ${key} exceeds maximum field name length ${MAX_FIELD_NAME_LENGTH}.`
    );
  }
  if (key.startsWith("$")) {
    return refuse(`Field name ${key} starts with a '$', which is reserved.`);
  }
  for (let i = 0; i < key.length; i += 1) {
    const code = key.charCodeAt(i);
    if (code < 32 || code >= 127) {
      return refuse(
        `Field name ${key} has invalid character '${key[i]}': Field names can only contain non-control ASCII characters`
      );
    }
  }
  return Result.succeed(key);
};

const isPlainObject = (value: object): boolean => {
  const prototype = Object.getPrototypeOf(value);
  return (
    prototype === null ||
    prototype === Object.prototype ||
    prototype?.constructor?.name === "Object"
  );
};

const eightByteTag = (
  tag: "$integer" | "$float",
  write: (view: DataView) => void
): JSONValue => {
  const buffer = new ArrayBuffer(8);
  write(new DataView(buffer));
  return { [tag]: Base64.encode(new Uint8Array(buffer)) };
};

const encodeScalar = (value: Value, path: string): Wire<JSONValue> => {
  if (value === undefined) {
    return refuse(
      `undefined is not a valid value${path ? ` (at ${path})` : ""}`
    );
  }
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string"
  ) {
    return Result.succeed(value);
  }
  if (typeof value === "bigint") {
    if (value < MIN_INT64 || MAX_INT64 < value) {
      return refuse(
        `BigInt ${value} does not fit into a 64-bit signed integer.`
      );
    }
    return Result.succeed(
      eightByteTag("$integer", (view) => view.setBigInt64(0, value, true))
    );
  }
  if (typeof value === "number") {
    return Result.succeed(
      isSpecialFloat(value)
        ? eightByteTag("$float", (view) => view.setFloat64(0, value, true))
        : value
    );
  }
  if (value instanceof ArrayBuffer) {
    return Result.succeed({ $bytes: Base64.encode(new Uint8Array(value)) });
  }
  return refuse(
    `${String(value)} is not a supported value${path ? ` (at ${path})` : ""}`
  );
};

const encode = (value: Value, path: string): Wire<JSONValue> => {
  if (Array.isArray(value)) {
    const out: JSONValue[] = [];
    for (const [i, item] of value.entries()) {
      const encoded = encode(item, `${path}[${i}]`);
      if (Result.isFailure(encoded)) {
        return encoded;
      }
      out.push(encoded.success);
    }
    return Result.succeed(out);
  }
  if (
    value === null ||
    typeof value !== "object" ||
    value instanceof ArrayBuffer ||
    !isPlainObject(value)
  ) {
    return encodeScalar(value, path);
  }
  const out: Record<string, JSONValue> = {};
  const entries = Object.entries(value).sort(([a], [b]) => byCodeUnit(a, b));
  for (const [key, item] of entries) {
    if (item === undefined) {
      continue;
    }
    const field = checkFieldName(key);
    if (Result.isFailure(field)) {
      return field;
    }
    const encoded = encode(item, `${path}.${key}`);
    if (Result.isFailure(encoded)) {
      return encoded;
    }
    out[key] = encoded.success;
  }
  return Result.succeed(out);
};

const decodeTagged = (key: string, tagged: JSONValue): Wire<Value> => {
  if (typeof tagged !== "string") {
    return refuse(`Malformed ${key} field`);
  }
  if (key === "$bytes") {
    const bytes = Base64.decodeLenient(tagged);
    return Result.isFailure(bytes)
      ? refuse(`Malformed ${key} field`)
      : Result.succeed(bytes.success.slice().buffer as ArrayBuffer);
  }
  const view = eightBytes(tagged, key);
  if (Result.isFailure(view)) {
    return Result.fail(view.failure);
  }
  if (key === "$integer") {
    return Result.succeed(view.success.getBigInt64(0, true));
  }
  const float = view.success.getFloat64(0, true);
  return isSpecialFloat(float)
    ? Result.succeed(float)
    : refuse(`Float ${float} should be encoded as a number`);
};

const TAGS = new Set(["$bytes", "$integer", "$float"]);

const decode = (value: JSONValue): Wire<Value> => {
  if (value === null || typeof value !== "object") {
    return Result.succeed(value);
  }
  if (Array.isArray(value)) {
    const out: Value[] = [];
    for (const item of value) {
      const decoded = decode(item);
      if (Result.isFailure(decoded)) {
        return decoded;
      }
      out.push(decoded.success);
    }
    return Result.succeed(out);
  }
  const entries = Object.entries(value);
  const [only] = entries;
  if (entries.length === 1 && only && TAGS.has(only[0])) {
    return decodeTagged(only[0], only[1]);
  }
  const out: Record<string, Value> = {};
  for (const [key, item] of entries) {
    const field = checkFieldName(key);
    if (Result.isFailure(field)) {
      return field;
    }
    const decoded = decode(item);
    if (Result.isFailure(decoded)) {
      return decoded;
    }
    out[key] = decoded.success;
  }
  return Result.succeed(out);
};

/** A value in its JSON form, or why it has none. */
export const encodeWireValue = (value: Value): Wire<JSONValue> =>
  encode(value, "");

/** A value read back from its JSON form, or why it reads as none. */
export const decodeWireValue = (value: JSONValue): Wire<Value> => decode(value);

const orThrow = <A>(result: Wire<A>): A =>
  Result.getOrThrowWith(result, (error) => new Error(error.message));

/** A value in its JSON form, ready for `JSON.stringify`. */
export const toWireJson = (value: Value): JSONValue =>
  orThrow(encodeWireValue(value));

/** A value read back from its JSON form. */
export const fromWireJson = (value: JSONValue): Value =>
  orThrow(decodeWireValue(value));

const isValue = (input: unknown): input is Value =>
  input === null ||
  ["bigint", "number", "boolean", "string", "object"].includes(typeof input);

/** Any value the app API carries, as its type. */
export const WireValue = Schema.declare(isValue, {
  identifier: "WireValue",
  description:
    "A value the app API carries: JSON, plus 64-bit integers, bytes and the floats JSON has no number for",
});

const asIssue =
  (input: unknown) =>
  (error: WireValueError): SchemaIssue.Issue =>
    new SchemaIssue.InvalidValue({ message: error.message }, input);

/**
 * A value from its JSON form: the tagged forms read back, keys checked, and
 * written with keys sorted, byte for byte as builds older than 1.1.0 expect.
 */
export const WireValueFromJson = Schema.Json.pipe(
  Schema.decodeTo(
    WireValue,
    SchemaTransformation.transformEffect({
      decode: (json) =>
        Effect.mapError(
          Effect.fromResult(decodeWireValue(json as JSONValue)),
          asIssue(json)
        ),
      encode: (value) =>
        Effect.mapError(
          Effect.fromResult(encodeWireValue(value)),
          asIssue(value)
        ),
    })
  )
);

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
