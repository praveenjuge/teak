/**
 * Sample answers and bodies for every `/v1` operation, made from the same
 * Effect Schemas by `Arbitrary` with a fixed seed. The native apps' tests read
 * each sample into its generated model, write it back, and expect `kept`: the
 * sample with what the model leaves out removed (keys the schema doesn't
 * declare, and nulls it reads as absent).
 */
import { Arbitrary, Effect, Match, Schema, type SchemaAST } from "effect";
import { V1_AREAS, v1Endpoint, v1OperationsIn } from "../../src/httpApi";
import type { NativeDeclaration, NativeType } from "./ir";
import type { V1Models, V1Sample } from "./v1";

const SAMPLES_PER_SCHEMA = 3;

interface EndpointShape {
  readonly payload: ReadonlyMap<
    string,
    { readonly schemas: readonly Schema.Top[] }
  >;
  readonly success: ReadonlySet<Schema.Top>;
}

const isNoContent = (ast: SchemaAST.AST) =>
  ast._tag === "Void" || ast._tag === "Undefined";

const samplesOf = (schema: Schema.Top, seed: string): unknown[] => {
  const values = Effect.runSync(
    Arbitrary.sampleEffect(
      Arbitrary.schema(schema as Schema.Codec<unknown, unknown>),
      {
        count: SAMPLES_PER_SCHEMA,
        seed,
        size: 3,
        maxDiscards: 20_000,
      }
    )
  );
  const codec = Schema.toCodecJson(schema as Schema.Codec<unknown, unknown>);
  const encode = Schema.encodeUnknownSync(codec);
  const fits = Schema.is(Schema.toType(codec));
  const decode = Schema.decodeUnknownExit(codec);
  return values.map((value) => {
    const sent = wellFormed(encode(value));
    const portable = portableNumbers(sent);
    return fits(value) && decode(portable)._tag === "Success" ? portable : sent;
  });
};

/**
 * Doubles that every JSON reader reads back the same: 6 significant digits,
 * between 1e-6 and 1e15. Foundation's JSONSerialization reads long, huge and
 * tiny numbers as decimals that don't equal the double Swift writes back.
 */
const portableNumbers = (value: unknown): unknown => {
  if (typeof value === "number") {
    if (Number.isSafeInteger(value) || !Number.isFinite(value)) {
      return value;
    }
    if (Math.abs(value) < 1e-6) {
      return 0;
    }
    if (Math.abs(value) >= 1e15) {
      return Math.sign(value) * 1e15;
    }
    return Number(value.toPrecision(6));
  }
  if (Array.isArray(value)) {
    return value.map(portableNumbers);
  }
  return value && typeof value === "object"
    ? Object.fromEntries(
        Object.entries(value).map(([key, entry]) => [
          key,
          portableNumbers(entry),
        ])
      )
    : value;
};

/** Lone surrogates as U+FFFD: JSON parsers on Apple platforms refuse them. */
const wellFormed = (value: unknown): unknown => {
  if (typeof value === "string") {
    return value.toWellFormed();
  }
  if (Array.isArray(value)) {
    return value.map(wellFormed);
  }
  return value && typeof value === "object"
    ? Object.fromEntries(
        Object.entries(value).map(([key, entry]) => [
          key.toWellFormed(),
          wellFormed(entry),
        ])
      )
    : value;
};

/** What a native model reading `value` as `type` writes back. */
const kept = (
  value: unknown,
  type: NativeType,
  models: V1Models,
  byPath: ReadonlyMap<string, NativeDeclaration>
): unknown =>
  Match.value(type).pipe(
    Match.tag("List", ({ item }) =>
      (value as unknown[]).map((entry) => kept(entry, item, models, byPath))
    ),
    Match.tag("Map", ({ value: inner }) =>
      Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
          key,
          kept(entry, inner, models, byPath),
        ])
      )
    ),
    Match.tag("Named", ({ path }) => {
      const key = path.join(".");
      const declaration = byPath.get(key);
      if (declaration?._tag !== "Struct") {
        return value;
      }
      const writesNull = models.bodyStructs.has(key);
      const record = value as Record<string, unknown>;
      return Object.fromEntries(
        declaration.fields.flatMap((field) => {
          if (!(field.key in record)) {
            return [];
          }
          const entry = record[field.key];
          if (entry === null) {
            return writesNull && field.nullable ? [[field.key, null]] : [];
          }
          return [[field.key, kept(entry, field.type, models, byPath)]];
        })
      );
    }),
    Match.orElse(() => value)
  );

export const v1Samples = (models: V1Models) => {
  const byPath = new Map(
    models.declarations.map((declaration) => [
      declaration.path.join("."),
      declaration,
    ])
  );
  const operations = new Map(
    models.operations.map((operation) => [operation.id, operation])
  );
  const result: Record<string, { answers?: V1Sample[]; bodies?: V1Sample[] }> =
    {};
  for (const id of V1_AREAS.flatMap(v1OperationsIn)) {
    const endpoint = v1Endpoint(id) as unknown as EndpointShape;
    const operation = operations.get(id);
    const success = [...endpoint.success][0];
    const payload = [...endpoint.payload.values()][0]?.schemas[0];
    const entry: { answers?: V1Sample[]; bodies?: V1Sample[] } = {};
    if (success && !isNoContent(success.ast) && operation?.answer) {
      const type = operation.answer;
      entry.answers = samplesOf(success, `${id}:answer`).map((sent) => ({
        sent,
        kept: kept(sent, type, models, byPath),
      }));
    }
    if (payload && operation?.body) {
      const type = operation.body;
      entry.bodies = samplesOf(payload, `${id}:body`).map((sent) => ({
        sent,
        kept: kept(sent, type, models, byPath),
      }));
    }
    if (entry.answers || entry.bodies) {
      result[id] = entry;
    }
  }
  return result;
};
