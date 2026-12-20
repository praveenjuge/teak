import { Exit, Schema, type SchemaIssue } from "effect";
import type { PublicApiOperationId } from "./contract";
import { leafMessage, leaves } from "./issues";
import type { ApiOperation } from "./openapi/build";
import { API_OPERATIONS } from "./openapi/document";
import { ApiError } from "./schemas/meta";
import { withoutWebOnlyFields } from "./webOnly";

// Whether an answer the API gave is what the contract says it gives: the
// success schema for a 2xx, `ApiError` for anything else. A typed client
// (`./client.ts`) decodes answers with the same schemas, so an answer that
// fails here is one a client would fail on.

type Decode = (input: unknown) => Exit.Exit<unknown, Schema.SchemaError>;

const decoders = new Map<string, Decode | null>();

// A success answer may hold no key the contract doesn't name; an error
// body may carry more (`startExport`'s 409 has the running `job`).
const decoderOf = (schema: Schema.Top, excess: "error" | "ignore"): Decode =>
  Schema.decodeUnknownExit(
    Schema.toCodecJson(schema) as unknown as Schema.Decoder<unknown>,
    { onExcessProperty: excess, errors: "all" }
  );

const answerDecoder = (
  id: PublicApiOperationId,
  status: number
): Decode | null => {
  const key = `${id}:${status < 300 ? "ok" : "error"}`;
  if (!decoders.has(key)) {
    const { response } = API_OPERATIONS[id] as ApiOperation;
    const schema = status < 300 ? response : ApiError;
    decoders.set(
      key,
      schema ? decoderOf(schema, status < 300 ? "error" : "ignore") : null
    );
  }
  return decoders.get(key) ?? null;
};

const describe = (issue: SchemaIssue.Issue): string[] =>
  leaves(issue)
    .slice(0, 5)
    .map((leaf) =>
      leaf._tag === "Pointer"
        ? `${leaf.path.join(".")}: ${leafMessage(leaf.issue)}`
        : leafMessage(leaf)
    );

/**
 * What doesn't fit the contract in one answer: an empty list when it all
 * fits (or the operation declares no body for that status).
 */
export const checkV1Answer = (
  id: PublicApiOperationId,
  status: number,
  body: unknown
): string[] => {
  if (status === 204) {
    return [];
  }
  const decode = answerDecoder(id, status);
  if (!decode) {
    return [];
  }
  const exit = decode(
    status < 300 ? withoutWebOnlyFields(id, body).body : body
  );
  if (Exit.isSuccess(exit)) {
    return [];
  }
  const failure = exit.cause.reasons.find((reason) => reason._tag === "Fail");
  return failure
    ? describe((failure as { error: Schema.SchemaError }).error.issue)
    : ["the answer couldn't be decoded"];
};
