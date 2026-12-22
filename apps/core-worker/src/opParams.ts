import {
  isSameUserNamespace,
  isValidObjectKey,
} from "@teak/shared/files/storage";
import { Effect, Schema } from "effect";
import { InvalidOpInput } from "./opFailure";

export type RawOpParams = Record<string, unknown>;

/**
 * Reads untrusted op input with `schema`. A value that doesn't fit is refused
 * with `message`, the code the caller sees; the schema's own issue isn't sent.
 */
export const opInput = <A>(
  schema: Schema.Decoder<A>,
  message: `invalid_${string}`
): ((value: unknown) => Effect.Effect<A, InvalidOpInput>) => {
  const decode = Schema.decodeUnknownEffect(schema);
  return (value) =>
    Effect.mapError(decode(value), () => new InvalidOpInput(message));
};

/** A non-empty string of at most `max` characters. */
export const boundedText = (max: number) =>
  Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(max));

export const ObjectKey = Schema.String.check(
  Schema.makeFilter((key: string) => isValidObjectKey(key))
);

const objectKey = opInput(ObjectKey, "invalid_storage_key");

export const requiredString = (
  params: RawOpParams,
  key: string
): Effect.Effect<string, InvalidOpInput> => {
  const value = params[key];
  return typeof value === "string" && value
    ? Effect.succeed(value)
    : Effect.fail(new InvalidOpInput(`invalid_${key}`));
};

export const optionalString = (
  params: RawOpParams,
  key: string
): string | null => {
  const value = params[key];
  return typeof value === "string" && value ? value : null;
};

export const objectKeyParam = (
  params: RawOpParams,
  name = "key"
): Effect.Effect<string, InvalidOpInput> =>
  Effect.flatMap(requiredString(params, name), objectKey);

/** `sourceKey` and `destinationKey`, both of the same user. */
export const sameUserKeys = Effect.fnUntraced(function* (params: RawOpParams) {
  const sourceKey = yield* objectKeyParam(params, "sourceKey");
  const destinationKey = yield* objectKeyParam(params, "destinationKey");
  if (!isSameUserNamespace(sourceKey, destinationKey)) {
    return yield* new InvalidOpInput("invalid_storage_key");
  }
  return { destinationKey, sourceKey };
});

export const derivedKeyParams = Effect.fnUntraced(function* (
  params: RawOpParams
) {
  const keys = yield* sameUserKeys(params);
  if (keys.sourceKey === keys.destinationKey) {
    return yield* new InvalidOpInput("invalid_storage_key");
  }
  return keys;
});

export const optionalDerivedKey = Effect.fnUntraced(function* (
  params: RawOpParams,
  name: string,
  keys: { destinationKey: string; sourceKey: string }
) {
  const value = params[name];
  if (value === undefined || value === null) {
    return null;
  }
  const key = yield* objectKey(value);
  if (
    !isSameUserNamespace(keys.sourceKey, key) ||
    key === keys.sourceKey ||
    key === keys.destinationKey
  ) {
    return yield* new InvalidOpInput("invalid_storage_key");
  }
  return key;
});

export const optionalTitle = (
  params: RawOpParams
): Effect.Effect<string | null, InvalidOpInput> => {
  const title = optionalString(params, "title");
  return title !== null && title.length > 2000
    ? Effect.fail(new InvalidOpInput("invalid_title"))
    : Effect.succeed(title);
};
