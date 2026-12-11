import { Predicate, Schema } from "effect";

/**
 * The typed errors a `/v1` call fails with (`lib/appApi.ts`), in a module of
 * their own so screens can tell them apart without loading the client.
 */

/** The API refused the call: its status, `code`, message and other fields. */
export class V1Refusal extends Schema.TaggedError<V1Refusal>()("V1Refusal", {
  code: Schema.String,
  details: Schema.Record(Schema.String, Schema.Unknown),
  message: Schema.String,
  operationId: Schema.String,
  status: Schema.Number,
}) {
  /** The answer's body as sent: `code`, `message` and the rest. */
  get data(): Readonly<Record<string, unknown>> {
    return { ...this.details, code: this.code, message: this.message };
  }
}

/**
 * The call got no answer the app can use: the network failed, or the API
 * answered without an error code or with malformed JSON.
 */
export class V1Failed extends Schema.TaggedError<V1Failed>()("V1Failed", {
  cause: Schema.optional(Schema.Defect()),
  message: Schema.String,
  operationId: Schema.String,
  status: Schema.optional(Schema.Number),
}) {}

/** What a `/v1` call can fail with. */
export type V1Failure = V1Refusal | V1Failed;

/** The refusal `error` is, if it is one (optionally with this `code`). */
export const refusalOf = (
  error: unknown,
  code?: string
): V1Refusal | undefined =>
  Predicate.isTagged(error, "V1Refusal") &&
  (code === undefined || (error as V1Refusal).code === code)
    ? (error as V1Refusal)
    : undefined;

/** Whether the API refused with `code`. */
export const isRefusedWith = (error: unknown, code: string): boolean =>
  refusalOf(error, code) !== undefined;

/** The operation a failure from `v1` or `callV1` came from. */
export const failedFunctionOf = (error: unknown): string | undefined =>
  Predicate.isTagged(error, "V1Refusal") ||
  Predicate.isTagged(error, "V1Failed")
    ? (error as V1Failure).operationId
    : undefined;
