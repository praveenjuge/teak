import { Schema } from "effect";

/** The signed-in account, as the background reports it. */
export const User = Schema.Struct({
  email: Schema.String,
  id: Schema.String,
  name: Schema.optional(Schema.String),
});

/** The `message` of a background answer, when it has one. */
export const messageOf = (answer: unknown): string | null =>
  typeof answer === "object" &&
  answer !== null &&
  "message" in answer &&
  typeof answer.message === "string" &&
  answer.message
    ? answer.message
    : null;

/** Whether the background answered with `status: "error"`. */
export const isErrorAnswer = (answer: unknown) =>
  typeof answer === "object" &&
  answer !== null &&
  "status" in answer &&
  answer.status === "error";

export const causeMessage = (cause: unknown): string | null =>
  cause instanceof Error && cause.message ? cause.message : null;
