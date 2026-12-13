import { Predicate, Schema } from "effect";

export class V1Refusal extends Schema.TaggedError<V1Refusal>()("V1Refusal", {
  code: Schema.String,
  details: Schema.Record(Schema.String, Schema.Unknown),
  message: Schema.String,
  operationId: Schema.String,
  status: Schema.Number,
}) {
  get data(): Readonly<Record<string, unknown>> {
    return { ...this.details, code: this.code, message: this.message };
  }
}

export class V1Failed extends Schema.TaggedError<V1Failed>()("V1Failed", {
  cause: Schema.optional(Schema.Defect()),
  message: Schema.String,
  operationId: Schema.String,
  status: Schema.optional(Schema.Number),
}) {}

export type V1Failure = V1Refusal | V1Failed;

export const refusalOf = (
  error: unknown,
  code?: string
): V1Refusal | undefined =>
  Predicate.isTagged(error, "V1Refusal") &&
  (code === undefined || (error as V1Refusal).code === code)
    ? (error as V1Refusal)
    : undefined;

export const isRefusedWith = (error: unknown, code: string): boolean =>
  refusalOf(error, code) !== undefined;

export const failedFunctionOf = (error: unknown): string | undefined =>
  Predicate.isTagged(error, "V1Refusal") ||
  Predicate.isTagged(error, "V1Failed")
    ? (error as V1Failure).operationId
    : undefined;
