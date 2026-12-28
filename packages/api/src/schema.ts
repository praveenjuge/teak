/**
 * Small Schema helpers the contract is written with.
 */
import { Schema, SchemaTransformation } from "effect";

/**
 * JSON Schema keywords the document states for a field that the decoder
 * doesn't check itself (an `enum` the API checks later, a documented
 * `format`, a length a domain rule counts its own way).
 */
export const documented = (keywords: Record<string, unknown>) =>
  Schema.makeFilter(() => true, { toJsonSchema: () => keywords });

const URL_PATTERN = /^[a-z][a-z0-9+.-]*:/i;

/** Whether a string parses as an absolute URL. */
export const isUrl = (annotations?: { message?: string }) =>
  Schema.makeFilter(
    (value: string) => {
      if (!URL_PATTERN.test(value)) {
        return false;
      }
      return URL.canParse(value);
    },
    {
      expected: "an absolute URL",
      toJsonSchema: () => ({ format: "uri" }),
      ...annotations,
    }
  );

/** An absolute URL. */
export const Url = Schema.String.check(isUrl());

/**
 * A struct the API answers with fields it may add to over time: decoding
 * keeps only the declared ones.
 */
export const strictStruct = <const Fields extends Schema.Struct.Fields>(
  fields: Fields
) => Schema.Struct(fields);

/** Any JSON object, plus the fields it's known to have. */
export const looseStruct = <const Fields extends Schema.Struct.Fields>(
  fields: Fields
) =>
  Schema.StructWithRest(Schema.Struct(fields), [
    Schema.Record(Schema.String, Schema.Unknown),
  ]);

/** Both structs' fields. */
export const intersect = <
  const A extends Schema.Struct.Fields,
  const B extends Schema.Struct.Fields,
>(
  a: Schema.Struct<A>,
  b: Schema.Struct<B>
) => Schema.Struct({ ...a.fields, ...b.fields });

/** A string with its outer whitespace removed. */
export const trimmed = <S extends Schema.Codec<string, string>>(schema: S) =>
  schema.pipe(Schema.decodeTo(Schema.String, SchemaTransformation.trim()));

/** A string lower-cased. */
export const lowercased = <S extends Schema.Codec<string, string>>(schema: S) =>
  schema.pipe(
    Schema.decodeTo(Schema.String, SchemaTransformation.toLowerCase())
  );

/** One field that says whether to read a card or job again. */
export const isProcessing = Schema.Boolean.annotate({
  description:
    "True while Teak is still working on this, so reading it again can bring something new.",
});
