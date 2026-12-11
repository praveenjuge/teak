import type { PublicApiOperationId } from "@teak/shared/publicApiContract";
import { Exit, Schema, SchemaAST } from "effect";
import {
  PUBLIC_API_BODIES,
  type PublicApiBodyOperationId,
  parsePublicApiBody,
} from "./bodies";
import { v1Endpoint } from "./httpApi";
import { decodeRequest, explainFirstIssue } from "./issues";
import { API_OPERATIONS } from "./openapi/document";

// What the `/v1` contract makes of a request's query and JSON body, decoded
// as `HttpApiBuilder` decodes them: `null` when it takes them, or the
// refusal the API answers with.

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
const queryRecord = (id: PublicApiOperationId, params: URLSearchParams) => {
  const fields =
    (API_OPERATIONS[id] as { query?: Schema.Struct<Schema.Struct.Fields> })
      .query?.fields ?? {};
  const record: Record<string, string | string[]> = {};
  for (const [name, field] of Object.entries(fields)) {
    if (!params.has(name)) {
      continue;
    }
    const list =
      SchemaAST.toEncoded((field as Schema.Top).ast)._tag === "Arrays";
    record[name] = list ? params.getAll(name) : (params.get(name) as string);
  }
  return record;
};

/** The query parameters, refused or not. */
export const checkV1Query = (
  id: PublicApiOperationId,
  url: URL
): V1Refusal | null => {
  const decode = queryDecoderOf(id);
  if (!decode) {
    return null;
  }
  const decoded = decode(queryRecord(id, url.searchParams));
  if (Exit.isSuccess(decoded)) {
    return null;
  }
  const failure = Exit.findErrorOption(decoded);
  return {
    code: "INVALID_INPUT",
    error:
      failure._tag === "Some"
        ? explainFirstIssue(failure.value.issue)
        : "Invalid input",
  };
};

/**
 * The JSON body, refused or not, read as the vault reads it: strict JSON,
 * and a `PUBLIC_API_BODIES` body through `parsePublicApiBody`.
 */
export const checkV1Body = (
  id: PublicApiOperationId,
  text: string
): V1Refusal | null => {
  const schema = bodySchemaOf(id);
  if (!schema) {
    return null;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { code: "BAD_REQUEST", error: "Invalid JSON body" };
  }
  if (id in PUBLIC_API_BODIES) {
    const parsed = parsePublicApiBody(id as PublicApiBodyOperationId, value);
    return "error" in parsed
      ? { code: "INVALID_INPUT", error: parsed.error }
      : null;
  }
  const decoded = decodeRequest(schema as Schema.Decoder<unknown>, value);
  return "error" in decoded
    ? { code: "INVALID_INPUT", error: decoded.error }
    : null;
};
