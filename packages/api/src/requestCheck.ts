import { Exit, Option, Schema, SchemaAST, type SchemaIssue } from "effect";
import {
  PUBLIC_API_BODIES,
  type PublicApiBodyOperationId,
  parsePublicApiBody,
} from "./bodies";
import type { PublicApiOperationId } from "./contract";
import { type V1Input, v1Endpoint } from "./httpApi";
import { decodeRequest, leafMessage, leaves } from "./issues";
import { API_OPERATIONS } from "./openapi/document";

export interface V1Refusal {
  code: "BAD_REQUEST" | "INVALID_INPUT";
  error: string;
}

const bodySchemaOf = (id: PublicApiOperationId): Schema.Top | undefined =>
  (PUBLIC_API_BODIES as Partial<Record<string, Schema.Top>>)[id] ??
  (API_OPERATIONS[id] as { body?: Schema.Top }).body;

const queryDecoders = new Map<
  PublicApiOperationId,
  ((input: unknown) => Exit.Exit<unknown, Schema.SchemaError>) | null
>();

const queryDecoderOf = (id: PublicApiOperationId) => {
  if (!queryDecoders.has(id)) {
    const { query } = v1Endpoint(id);
    queryDecoders.set(
      id,
      query
        ? Schema.decodeUnknownExit(
            Schema.toCodecArrayFromSingle(
              query as Schema.Top
            ) as Schema.Decoder<unknown>
          )
        : null
    );
  }
  return queryDecoders.get(id) ?? null;
};

/**
 * The query as the vault reads it: a parameter the contract takes once is
 * its first value (`URLSearchParams.get`), a list every value.
 */
const queryFieldsOf = (id: PublicApiOperationId): Schema.Struct.Fields =>
  (API_OPERATIONS[id] as { query?: Schema.Struct<Schema.Struct.Fields> }).query
    ?.fields ?? {};

const queryRecord = (id: PublicApiOperationId, params: URLSearchParams) => {
  const fields = queryFieldsOf(id);
  const record: Record<string, string | string[]> = {};
  for (const [name, field] of Object.entries(fields)) {
    if (!params.has(name)) {
      continue;
    }
    const schema = field as Schema.Top;
    const reading = queryReadingOf(schema);
    const read = (value: string) => (reading.trim ? value.trim() : value);
    const kept = (value: string) =>
      !(reading.blank === "absent" && value === "");
    if (SchemaAST.toEncoded(schema.ast)._tag === "Arrays") {
      const values = params.getAll(name).map(read).filter(kept);
      if (values.length > 0) {
        record[name] = values;
      }
      continue;
    }
    const value = read(params.get(name) as string);
    if (
      kept(value) &&
      !(reading.invalid === "absent" && !takes(schema, value))
    ) {
      record[name] = value;
    }
  }
  return record;
};

/**
 * How the vault reads a query parameter before judging it, as its schema's
 * `queryReading` annotation says: trimmed, a blank value as no value, or a
 * value it can't read as no value. By default, as it was sent.
 */
export interface QueryReading {
  readonly blank?: "absent";
  readonly invalid?: "absent";
  readonly trim?: boolean;
}

const queryReadingOf = (schema: Schema.Top): QueryReading =>
  SchemaAST.resolveAt<QueryReading>("queryReading")(schema.ast) ?? {};

/** Whether a parameter's schema takes a value. */
const takes = (schema: Schema.Top, value: string) =>
  Exit.isSuccess(
    Schema.decodeUnknownExit(
      Schema.toCodecStringTree(schema) as unknown as Schema.Decoder<unknown>
    )(value)
  );

/**
 * The query parameters as the operation's schema decodes them, read as the
 * vault reads them, or the refusal the API answers with.
 */
const decodeV1Query = (
  id: PublicApiOperationId,
  params: URLSearchParams
): { value: Record<string, unknown> } | { refusal: V1Refusal } => {
  const decode = queryDecoderOf(id);
  if (!decode) {
    return { value: {} };
  }
  const decoded = decode(queryRecord(id, params));
  if (Exit.isSuccess(decoded)) {
    return { value: decoded.value as Record<string, unknown> };
  }
  const failure = Exit.findErrorOption(decoded);
  return {
    refusal: {
      code: "INVALID_INPUT",
      error:
        failure._tag === "Some"
          ? explainQueryIssue(id, failure.value.issue)
          : "Invalid input",
    },
  };
};

/**
 * A refused parameter's message: its field's `missing` when it was left
 * out and has one, else its own `message` when it has one (one sentence
 * whatever is wrong, as the vault words it), otherwise the first
 * problem's message, which a check words in full.
 */
const explainQueryIssue = (
  id: PublicApiOperationId,
  issue: SchemaIssue.Issue
): string => {
  const [first] = leaves(issue);
  if (!first) {
    return "Invalid input";
  }
  const name =
    first._tag === "Pointer" && first.path.length > 0
      ? String(first.path[0])
      : undefined;
  if (name === undefined) {
    return leafMessage(first);
  }
  const inner = first._tag === "Pointer" ? first.issue : first;
  const field = queryFieldsOf(id)[name] as Schema.Top | undefined;
  const missing =
    inner._tag === "MissingKey" && field
      ? SchemaAST.resolveAt<string>("missing")(field.ast)
      : undefined;
  if (typeof missing === "string") {
    return missing;
  }
  const message = field
    ? SchemaAST.resolveAt<string>("message")(field.ast)
    : undefined;
  if (typeof message === "string") {
    return message;
  }
  return inner._tag === "Filter"
    ? leafMessage(first)
    : `Query parameter \`${name}\` is invalid`;
};

const parseJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown)
);

/**
 * The JSON body as the operation's schema decodes it, or the refusal the
 * API answers with: strict JSON, and a `PUBLIC_API_BODIES` body through
 * `parsePublicApiBody`.
 */
export const decodeV1Body = (
  id: PublicApiOperationId,
  text: string
): { value: unknown } | { refusal: V1Refusal } => {
  const schema = bodySchemaOf(id);
  if (!schema) {
    return { value: undefined };
  }
  const parsed = parseJson(text);
  if (Option.isNone(parsed)) {
    return { refusal: { code: "BAD_REQUEST", error: "Invalid JSON body" } };
  }
  const decoded = decodeJsonBody(id, schema, parsed.value);
  return "error" in decoded
    ? { refusal: { code: "INVALID_INPUT", error: decoded.error } }
    : decoded;
};

const decodeJsonBody = (
  id: PublicApiOperationId,
  schema: Schema.Top,
  value: unknown
): { value: unknown } | { error: string } => {
  if (id in PUBLIC_API_BODIES) {
    const parsed = parsePublicApiBody(id as PublicApiBodyOperationId, value);
    return "error" in parsed ? parsed : { value: parsed.body };
  }
  return decodeRequest(schema as Schema.Decoder<unknown>, value);
};

/**
 * One `/v1` request, read once: its path parameters, query and body as the
 * operation's schemas decode them, or the 400 the API answers with. The
 * decoded values are plain, so they cross into the caller's vault as they
 * are.
 */
export const decodeV1Request = <Id extends PublicApiOperationId>(
  id: Id,
  request: {
    readonly body: string;
    readonly params: Readonly<Record<string, string>>;
    readonly query: URLSearchParams;
  }
): { input: V1Input<Id> } | { refusal: V1Refusal } => {
  const query = decodeV1Query(id, request.query);
  if ("refusal" in query) {
    return query;
  }
  const body = decodeV1Body(id, request.body);
  if ("refusal" in body) {
    return body;
  }
  return {
    input: {
      body: body.value,
      params: { ...request.params },
      query: query.value,
    } as V1Input<Id>,
  };
};
